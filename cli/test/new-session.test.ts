import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { parse, stringify } from "yaml";
import { taskAdd } from "../src/commands/task.js";
import { readEvents } from "../src/events/log.js";
import { readRun, withRunLock, writeRun } from "../src/run/store.js";
import {
  expectLifecycle,
  setupDispatchProject,
} from "./helpers/dispatch-project.js";

describe("a new session for a finished agent", () => {
  const project = setupDispatchProject();
  const directory = () => join(project.root, ".fenrir/runs/test");
  const receipt = async () =>
    JSON.parse(
      await readFile(
        join(project.root, ".worktree/feat/task/receipt.json"),
        "utf8",
      ),
    );
  const configure = async (home?: string) => {
    await project.configure();
    const file = join(project.root, ".fenrir/config.yaml");
    const config = parse(await readFile(file, "utf8"));
    if (home) config.roles.worker.home = home;
    await writeFile(file, stringify(config));
  };

  it.each(["requested", "home", "provider"] as const)(
    "starts the next attempt in the present home for %s, preserving task and identity",
    async (reason) => {
      const homes = join(project.root, "homes.yaml");
      const oldHome = join(project.root, "old-home");
      const presentHome = join(project.root, "present-home");
      await mkdir(oldHome);
      await mkdir(presentHome);
      await writeFile(
        homes,
        stringify({ codex: { old: oldHome, present: presentHome } }),
      );
      vi.stubEnv("FENRIR_HOMES_FILE", homes);
      project.launchArgs = ["-cmodel_provider=old"];
      await configure("old");
      await taskAdd(
        "card",
        { run: "test", title: "Work", owner: "worker" },
        project.root,
      );
      const first = await project.completed(
        "test",
        await project.dispatch({ task: "card" }),
      );
      if (reason !== "provider") await rm(oldHome, { recursive: true });
      project.launchArgs = ["-cmodel_provider=present"];
      await configure("present");
      await writeFile(
        project.command,
        (await readFile(project.command, "utf8")).replace(
          'const session = "fake-session";',
          'const session = "new-session";',
        ),
      );
      const second = await project.completed(
        "test",
        await project.dispatch({
          resume: first.name,
          newSession: reason === "requested",
        }),
      );
      expect(second).toMatchObject({
        name: first.name,
        task: "card",
        attempt: 2,
        session_id: "new-session",
        home: "present",
        home_path: presentHome,
        provider: "present",
        status: "succeeded",
      });
      expect((await readRun(project.root, "test")).agents).toHaveLength(1);
      expect((await receipt()).args).not.toContain("resume");
      expect((await receipt()).home).toBe(presentHome);
      expect((await receipt()).stdin).toContain("Attempt 1 prompt");
      expect(
        await expectLifecycle(project.root, "test", first.name, 2),
      ).toContain("agent.session");
      const events = await readEvents(project.root, "test");
      expect(
        events.filter((event) => event.type === "agent.dispatched"),
      ).toMatchObject([
        { attempt: 1, resumed: false },
        { attempt: 2, resumed: false, new_session: reason },
      ]);
      expect(
        events.filter((event) => event.type === "agent.exited"),
      ).toMatchObject([
        { attempt: 1, status: "succeeded" },
        { attempt: 2, status: "succeeded" },
      ]);
      expect(
        events.filter((event) => event.type === "agent.usage"),
      ).toMatchObject([
        { attempt: 1, usage: { input_tokens: 100 } },
        { attempt: 2, usage: { input_tokens: 100 } },
      ]);
      await project.completed(
        "test",
        await project.dispatch({ resume: first.name }),
      );
      expect(
        (await readEvents(project.root, "test")).filter(
          (event) => event.type === "agent.usage",
        ),
      ).toMatchObject([
        { attempt: 1, usage: { input_tokens: 100 } },
        { attempt: 2, usage: { input_tokens: 100 } },
        { attempt: 3, usage: { input_tokens: 150 } },
      ]);
    },
  );

  it.each(["requested", "home", "provider"] as const)(
    "clears the recorded home when the role names none (%s)",
    async (reason) => {
      const oldHome = join(project.root, "old-home");
      const homes = join(project.root, "homes.yaml");
      await mkdir(oldHome);
      await writeFile(homes, stringify({ codex: { old: oldHome } }));
      vi.stubEnv("FENRIR_HOMES_FILE", homes);
      vi.stubEnv("CODEX_HOME", "inherited-home");
      await configure("old");
      const first = await project.completed("test", await project.dispatch());
      if (reason === "home") await rm(oldHome, { recursive: true });
      if (reason === "provider")
        project.launchArgs = ["-cmodel_provider=present"];
      await configure();
      const next = await project.completed(
        "test",
        await project.dispatch({
          resume: first.name,
          newSession: reason === "requested",
        }),
      );
      expect(next).not.toHaveProperty("home");
      expect(next).not.toHaveProperty("home_path");
      expect((await receipt()).home).toBe("inherited-home");
      expect(
        (await readEvents(project.root, "test")).find(
          (event) => event.type === "agent.dispatched" && event.attempt === 2,
        ),
      ).toMatchObject({ new_session: reason, resumed: false });
    },
  );

  it("replays all original messages once, with only the new prompt inside sent bounds", async () => {
    const original = "Original task with <<<FENRIR_HISTORY>>> Attempt 99 reply";
    await writeFile(join(project.root, "task.txt"), original);
    const first = await project.completed(
      "test",
      await project.dispatch({ attachDiff: "HEAD" }),
    );
    await writeFile(join(project.root, "task.txt"), "Second prompt");
    await project.completed(
      "test",
      await project.dispatch({ resume: first.name }),
    );
    const prompt = "New task prompt";
    await writeFile(join(project.root, "task.txt"), prompt);
    await project.completed(
      "test",
      await project.dispatch({
        resume: first.name,
        newSession: true,
        attachDiff: "HEAD",
      }),
    );
    const text: string = (await receipt()).stdin;
    expect(text.match(/Follow the worker instructions\./g)).toHaveLength(1);
    expect(text.match(/## Review inputs/g)).toHaveLength(1);
    expect(text.match(/Original task with/g)).toHaveLength(1);
    const ordered = [
      "Follow the worker instructions.",
      "The earlier session cannot be continued.",
      "Attempt 1 prompt",
      original,
      "Attempt 1 reply",
      "completed",
      "Attempt 2 prompt",
      "Second prompt",
      "Attempt 2 reply",
      "resumed",
      "New prompt follows",
      prompt,
      "## Review inputs",
    ];
    let offset = 0;
    for (const part of ordered) {
      const index = text.indexOf(part, offset);
      expect(index, part).toBeGreaterThanOrEqual(offset);
      offset = index + part.length;
    }
    const events = await readEvents(project.root, "test");
    const sent = events.find(
      (event) => event.type === "agent.dispatched" && event.attempt === 3,
    );
    if (sent?.type !== "agent.dispatched" || !sent.sent)
      throw new Error("Missing sent record.");
    expect(sent.sent).toMatchObject({ excerpt: prompt, chars: prompt.length });
    expect(text.slice(sent.sent.start, sent.sent.end)).toBe(prompt);
    expect(
      await readFile(join(directory(), "messages", sent.sent.file), "utf8"),
    ).toBe(text);
    // A later hand-over cuts the earlier hand-over out of attempt 3's prompt.
    await writeFile(join(project.root, "task.txt"), "Fourth prompt");
    await project.completed(
      "test",
      await project.dispatch({ resume: first.name, newSession: true }),
    );
    expect((await receipt()).stdin.match(/Original task with/g)).toHaveLength(
      1,
    );
    expect(
      (await receipt()).stdin.match(/The earlier session cannot be continued/g),
    ).toHaveLength(1);
  });

  it("resumes legacy records without a provider even if the role's provider changes", async () => {
    const first = await project.completed("test", await project.dispatch());
    await withRunLock(project.root, async () => {
      const run = await readRun(project.root, "test");
      const previous = run.agents[0];
      if (!previous) throw new Error("Missing agent.");
      delete previous.provider;
      await writeRun(project.root, run);
    });
    project.launchArgs = ["-cmodel_provider=present"];
    await configure();
    await project.completed(
      "test",
      await project.dispatch({ resume: first.name }),
    );
    expect((await receipt()).args).toContain("resume");
    expect((await receipt()).stdin).not.toContain("earlier messages");
    const events = (await readEvents(project.root, "test")).filter(
      (event) => event.type === "agent.dispatched",
    );
    expect(events[1]).toMatchObject({ resumed: true });
    expect(events[1]).not.toHaveProperty("new_session");
  });

  it("starts without an old session id, and never retains one if the new attempt reports none", async () => {
    project.launchArgs = ["--fake-no-session"];
    await configure();
    const first = await project.completed("test", await project.dispatch());
    await expect(project.dispatch({ resume: first.name })).rejects.toThrow(
      "no session id",
    );
    project.launchArgs = [];
    await configure();
    const next = await project.completed(
      "test",
      await project.dispatch({ resume: first.name, newSession: true }),
    );
    expect(next.session_id).toBe("fake-session");
    project.launchArgs = ["--fake-no-session"];
    await configure();
    const last = await project.completed(
      "test",
      await project.dispatch({ resume: first.name, newSession: true }),
    );
    expect(last.session_id).toBeNull();
    expect(last.attempt).toBe(3);
  });

  it("keeps the resume guards for explicit new sessions", async () => {
    await expect(project.dispatch({ newSession: true })).rejects.toThrow(
      "requires --resume",
    );
    await taskAdd(
      "one",
      { run: "test", title: "One", owner: "worker" },
      project.root,
    );
    await taskAdd(
      "two",
      { run: "test", title: "Two", owner: "worker" },
      project.root,
    );
    const first = await project.completed(
      "test",
      await project.dispatch({ task: "one" }),
    );
    const options = { resume: first.name, newSession: true };
    await expect(project.dispatch({ ...options, task: "two" })).rejects.toThrow(
      "stays on its task",
    );
    await expect(
      project.dispatch({ ...options, role: "reviewer" }),
    ).rejects.toThrow("original role");
    await expect(
      project.dispatch({ ...options, branch: "feat/other" }),
    ).rejects.toThrow("original worktree");
    await project.configure("claude");
    await expect(project.dispatch(options)).rejects.toThrow(
      "original role and agent kind",
    );
    project.launchArgs = [`--fake-gate=${join(project.root, "release")}`];
    await configure();
    await project.dispatch(options);
    await expect(project.dispatch(options)).rejects.toThrow("still running");
    await writeFile(join(project.root, "release"), "");
    await project.completed("test", first.name);
  });

  it.each(["requested", "home", "provider"] as const)(
    "refuses unusable present homes before recreating a worktree (%s)",
    async (reason) => {
      const homes = join(project.root, "homes.yaml");
      const oldHome = join(project.root, "old-home");
      const missingHome = join(project.root, "missing-home");
      await mkdir(oldHome);
      await writeFile(homes, stringify({ codex: { old: oldHome } }));
      vi.stubEnv("FENRIR_HOMES_FILE", homes);
      await configure("old");
      const first = await project.completed("test", await project.dispatch());
      await project.git("worktree", "remove", "--force", first.worktree);
      if (reason === "home") await rm(oldHome, { recursive: true });
      if (reason === "provider")
        project.launchArgs = ["-cmodel_provider=present"];
      await configure("present");
      const absent = (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return null;
        throw error;
      };
      const snapshot = async () => ({
        files: await Promise.all(
          ["host.json", "run.json", "events.jsonl"].map((file) =>
            readFile(join(directory(), file), "utf8").catch(absent),
          ),
        ),
        worktree: await readdir(first.worktree).catch(absent),
        registered: (await project.git("worktree", "list", "--porcelain", "-z"))
          .stdout,
      });
      for (const content of [
        "codex: {}",
        stringify({ codex: { present: missingHome } }),
        "codex: [",
      ]) {
        await writeFile(homes, content);
        const before = await snapshot();
        expect(before.worktree).toBeNull();
        const expected = await project
          .dispatch({ run: "first", branch: "feat/first" })
          .catch((error: Error) => error);
        const error = await project
          .dispatch({
            resume: first.name,
            newSession: reason === "requested",
          })
          .catch((error: Error) => error);
        expect(error).toBeInstanceOf(Error);
        expect((error as Error).message).toContain('Home "present"');
        expect((error as Error).message).toBe((expected as Error).message);
        expect(await snapshot()).toEqual(before);
      }
    },
  );
});
