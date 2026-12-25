import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { stringify } from "yaml";
import { dispatch } from "../src/commands/dispatch.js";
import { status } from "../src/commands/status.js";
import { appendEvent, readEvents } from "../src/events/log.js";
import { readHost, writeHost } from "../src/host/state.js";
import { withRunLock, writeRun } from "../src/run/store.js";
import { setupHostQueue } from "./helpers/host-queue.js";
import { longTestTimeoutMs } from "./helpers/timing.js";

describe("a managed queue of cards", { timeout: longTestTimeoutMs }, () => {
  const {
    project,
    directory,
    starts,
    run,
    gated,
    release,
    until,
    ready,
    firstCardSettled,
  } = setupHostQueue();

  it.each(["requested", "home", "provider"] as const)(
    "decides a queued %s hand-over at launch and keeps the agent's task",
    async (reason) => {
      const oldHome = join(project.root, "old-home");
      const presentHome = join(project.root, "present-home");
      const homes = join(project.root, "homes.yaml");
      await mkdir(oldHome);
      await mkdir(presentHome);
      await writeFile(
        homes,
        stringify({ codex: { old: oldHome, present: presentHome } }),
      );
      vi.stubEnv("FENRIR_HOMES_FILE", homes);
      vi.stubEnv("CODEX_HOME", "inherited-home");
      project.roleHome = "old";
      await gated();
      await project.start("queue");
      await ready();
      await withRunLock(project.root, async () => {
        const record = await run();
        const first = record.agents[0];
        const host = await readHost(project.root, "garden");
        if (!first || !host) throw new Error("Missing host or first agent.");
        record.agents.push({
          ...first,
          name: "agent-old",
          task: "old",
          status: "succeeded",
          session_id: reason === "requested" ? null : "old-session",
          provider: null,
          pid: null,
          monitor_pid: null,
        });
        host.delivered.push("agent-old#1");
        await appendEvent(project.root, "garden", {
          source: "host",
          type: "task.added",
          task: "old",
          title: "Earlier work",
          owner: "worker",
          after: [],
        });
        await writeRun(project.root, record);
        await writeHost(project.root, host);
      });
      // Queue while the recorded home and provider still match.
      await dispatch(
        {
          run: "garden",
          role: "worker",
          branch: "feat/chain",
          promptFile: "requirement.txt",
          resume: "agent-old",
          after: "card3",
          ...(reason === "requested" ? { newSession: true } : {}),
        },
        project.root,
      );
      const queued = (await readHost(project.root, "garden"))?.queue.at(-1);
      expect(queued?.resume).toBe("agent-old");
      if (reason === "requested") expect(queued?.newSession).toBe(true);
      expect(
        (await run()).agents.find((agent) => agent.name === "agent-old")
          ?.attempt,
      ).toBe(1);
      // Only changes made after queueing make automatic resume impossible.
      if (reason !== "provider") await rm(oldHome, { recursive: true });
      project.roleHome = reason === "home" ? "present" : undefined;
      project.launchArgs.push("-cmodel_provider=present");
      await project.configure();
      await release(1, 2, 3);
      expect((await project.wait()).state).toBe("waiting-user");
      const agent = (await run()).agents.find(
        (entry) => entry.name === "agent-old",
      );
      expect(agent).toMatchObject({
        attempt: 2,
        task: "old",
        provider: "present",
        session_id: "fake-session",
        status: "succeeded",
      });
      if (reason === "home")
        expect(agent).toMatchObject({
          home: "present",
          home_path: presentHome,
        });
      else {
        expect(agent).not.toHaveProperty("home");
        expect(agent).not.toHaveProperty("home_path");
      }
      const receipt = JSON.parse(
        await readFile(
          join(project.root, ".worktree/feat/chain/receipt.json"),
          "utf8",
        ),
      );
      expect(receipt.args).not.toContain("resume");
      expect(receipt.home).toBe(
        reason === "home" ? presentHome : "inherited-home",
      );
      expect(receipt.stdin).toContain("This message is not available.");
      const event = (await readEvents(project.root, "garden")).find(
        (entry) =>
          entry.type === "agent.dispatched" && entry.agent === "agent-old",
      );
      expect(event).toMatchObject({
        attempt: 2,
        resumed: false,
        new_session: reason,
        task: "old",
      });
    },
  );

  it("sets the named home for every queued card and omits its path from host snapshots", async () => {
    const home = join(project.root, "account");
    const homes = join(project.root, "homes.yaml");
    await mkdir(home);
    await writeFile(homes, stringify({ codex: { account: home } }));
    vi.stubEnv("FENRIR_HOMES_FILE", homes);
    project.roleHome = "account";
    await gated();
    await project.start("queue");
    await ready();
    for (const card of [1, 2, 3]) {
      // The fake agent writes its receipt before it reports a session id.
      await until(async () =>
        (await run()).agents.some(
          (agent) => agent.task === `card${card}` && !!agent.session_id,
        ),
      );
      expect(await starts()).toContain(String(card));
      const receipt = JSON.parse(
        await readFile(
          join(project.root, ".worktree/feat/chain/receipt.json"),
          "utf8",
        ),
      );
      expect(receipt.home).toBe(home);
      const host = await readFile(join(directory(), "host.json"), "utf8");
      expect(host).not.toContain(home);
      expect(host).not.toContain("home_path");
      expect(
        JSON.stringify(await readEvents(project.root, "garden")),
      ).not.toContain(home);
      expect(
        await status({ run: "garden", json: true }, project.root),
      ).not.toContain(home);
      await release(card);
    }
    await project.wait();
    expect((await run()).agents).toMatchObject([
      { home: "account", home_path: home },
      { home: "account", home_path: home },
      { home: "account", home_path: home },
    ]);
    expect(
      (await readEvents(project.root, "garden")).filter(
        (event) => event.type === "agent.dispatched",
      ),
    ).toMatchObject([
      { home: "account" },
      { home: "account" },
      { home: "account" },
    ]);
    expect(
      await readFile(join(directory(), "host.json"), "utf8"),
    ).not.toContain("home_path");
  });

  it("refuses bad homes before adding an --after entry or changing run state", async () => {
    const homes = join(project.root, "homes.yaml");
    const path = join(project.root, "private-account");
    vi.stubEnv("FENRIR_HOMES_FILE", homes);
    await gated();
    await project.start("queue");
    await ready();
    await firstCardSettled();
    await appendEvent(project.root, "garden", {
      source: "host",
      type: "task.added",
      task: "card4",
      title: "Fourth",
      owner: "worker",
      after: [],
    });
    project.roleHome = "account";
    await project.configure();
    const snapshot = async () =>
      Promise.all(
        ["host.json", "run.json", "events.jsonl"].map((name) =>
          readFile(join(directory(), name), "utf8"),
        ),
      );
    const before = await snapshot();
    for (const failure of ["undefined", "missing", "file", "invalid"]) {
      if (failure === "file") await writeFile(path, "");
      await writeFile(
        homes,
        failure === "invalid"
          ? "codex: ["
          : stringify({
              codex: failure === "undefined" ? {} : { account: path },
            }),
      );
      const error = await dispatch(
        {
          run: "garden",
          role: "worker",
          branch: "feat/chain",
          promptFile: "requirement.txt",
          task: "card4",
          after: "card3",
        },
        project.root,
      ).catch((failure: Error) => failure);
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toContain('Home "account"');
      expect((error as Error).message).toContain('role "worker"');
      expect((error as Error).message).toContain(homes);
      expect((error as Error).message).not.toContain(path);
      expect(await snapshot()).toEqual(before);
    }
    project.roleHome = undefined;
    await project.configure();
    await release(1, 2, 3);
    await project.wait();
  });

  it("refuses unusable present homes before queueing a requested new session", async () => {
    const homes = join(project.root, "homes.yaml");
    const missingHome = join(project.root, "missing-home");
    const worktree = join(project.root, ".worktree/feat/chain");
    vi.stubEnv("FENRIR_HOMES_FILE", homes);
    await gated();
    await project.start("queue");
    await ready();
    await firstCardSettled();
    await withRunLock(project.root, async () => {
      const record = await run();
      const first = record.agents[0];
      const host = await readHost(project.root, "garden");
      if (!first || !host) throw new Error("Missing host or first agent.");
      record.agents.push({
        ...first,
        name: "agent-old",
        task: "old",
        status: "succeeded",
        session_id: "old-session",
        pid: null,
        monitor_pid: null,
        reported_at: new Date().toISOString(),
      });
      host.delivered.push("agent-old#1");
      await appendEvent(project.root, "garden", {
        source: "host",
        type: "task.added",
        task: "old",
        title: "Earlier work",
        owner: "worker",
        after: [],
      });
      await writeRun(project.root, record);
      await writeHost(project.root, host);
    });
    project.roleHome = "present";
    await project.configure();
    const snapshot = async () => ({
      files: await Promise.all(
        ["host.json", "run.json", "events.jsonl"].map((file) =>
          readFile(join(directory(), file), "utf8"),
        ),
      ),
      worktree: await readdir(worktree),
      registered: (await project.git("worktree", "list", "--porcelain", "-z"))
        .stdout,
    });
    const options = {
      run: "garden",
      role: "worker",
      branch: "feat/chain",
      promptFile: "requirement.txt",
      task: "old",
      after: "card3",
    };
    for (const content of [
      "codex: {}",
      stringify({ codex: { present: missingHome } }),
      "codex: [",
    ]) {
      await writeFile(homes, content);
      const before = await snapshot();
      const expected = await dispatch(options, project.root).catch(
        (error: Error) => error,
      );
      const error = await dispatch(
        { ...options, resume: "agent-old", newSession: true },
        project.root,
      ).catch((error: Error) => error);
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toContain('Home "present"');
      expect((error as Error).message).toBe((expected as Error).message);
      expect(await snapshot()).toEqual(before);
    }
    project.roleHome = undefined;
    await project.configure();
    await release(1, 2, 3);
    await project.wait();
  });
});
