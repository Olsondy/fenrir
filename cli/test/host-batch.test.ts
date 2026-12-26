import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { beforeEach, describe, expect, it } from "vitest";
import { mark, taskBatch } from "../src/commands/task.js";
import { appendEvent, eventsFile, readEvents } from "../src/events/log.js";
import { type HostRecord, writeHost } from "../src/host/state.js";
import { setupHostProject } from "./helpers/host-project.js";
import { within } from "./helpers/timing.js";

describe("batch sign-off rules", () => {
  const project = setupHostProject();
  let host: HostRecord;
  beforeEach(async () => {
    await mkdir(join(project.root, ".fenrir/runs/garden"), { recursive: true });
    const at = new Date().toISOString();
    host = {
      run: "garden",
      branch: "feat/task",
      base: "main",
      base_commit: "base",
      head: "head",
      after_run: null,
      session_id: null,
      state: "waiting-user",
      supervisor: null,
      turns: 0,
      turn_limit: 5,
      turn: null,
      turn_news: null,
      probed: true,
      briefed: true,
      resumed: false,
      queue: [],
      start_failures: [],
      chain_results: [],
      chain: null,
      queue_break: null,
      fresh: false,
      delivered: [],
      answers: [],
      answered: [],
      user_answers: [],
      checks_reported: null,
      reminders: 0,
      denied: [],
      board: null,
      message: "",
      reason: null,
      note: null,
      stop: null,
      started_at: at,
      updated_at: at,
    };
    await writeHost(project.root, host);
  });
  const batch = (text: string) =>
    taskBatch(
      { run: "garden" },
      project.root,
      Readable.from([Buffer.from(text)]),
    );

  it("guards the first level and standalone changes, then permits a change after an answer", async () => {
    const options = { run: "garden", level: "lite" };
    await expect(mark("plan", options, project.root)).rejects.toThrow(
      "waiting-user",
    );
    await expect(batch("mark plan --level lite")).rejects.toThrow("Line 1:");
    expect(await readEvents(project.root, "garden")).toEqual([]);
    await writeFile(
      eventsFile(project.root, "garden"),
      `${JSON.stringify({
        source: "cli",
        type: "host.started",
        run: "garden",
        at: host.started_at,
        branch: host.branch,
        resumed: false,
        level: "light",
      })}\n`,
    );
    expect(await mark("plan", options, project.root)).toContain("phase plan");
    expect(await batch("mark plan --level light")).toContain("1 update");
    const before = await readFile(eventsFile(project.root, "garden"));
    await expect(
      mark("plan", { run: "garden", level: "full" }, project.root),
    ).rejects.toThrow("user's agreement");
    expect(await readFile(eventsFile(project.root, "garden"))).toEqual(before);
    host.user_answers.push({
      task: "approve",
      at: new Date(Date.now() + within(0.001)).toISOString(),
    });
    await writeHost(project.root, host);
    await mark("plan", { run: "garden", level: "full" }, project.root);
    expect((await readEvents(project.root, "garden")).at(-1)).toMatchObject({
      level: "full",
    });
  });

  it("checks earlier batch levels and never records a partially approved batch", async () => {
    host.user_answers.push({ task: "approve", at: "2000-01-01T00:00:00.000Z" });
    await writeHost(project.root, host);
    await mark("plan", { run: "garden" }, project.root);
    const before = await readFile(eventsFile(project.root, "garden"));
    await expect(
      batch("mark plan --level lite\nmark review --level full"),
    ).rejects.toThrow(
      "Line 2: The level changes only with the user's agreement.",
    );
    expect(await readFile(eventsFile(project.root, "garden"))).toEqual(before);
    expect(
      await batch(
        "mark signoff\nmark plan --level lite\nmark review --level lite",
      ),
    ).toContain("3 updates");
    host.user_answers.push({
      task: "approve",
      at: new Date(Date.now() + within(0.001)).toISOString(),
    });
    await writeHost(project.root, host);
    expect(await batch("mark plan --level full")).toContain("1 update");
    expect((await readEvents(project.root, "garden")).at(-1)).toMatchObject({
      level: "full",
    });
  });

  it.each(["mark build", "mark signoff\nmark build"])(
    "refuses build before the user's answer: %s",
    async (text) => {
      await mark("plan", { run: "garden" }, project.root);
      const before = await readFile(eventsFile(project.root, "garden"));
      await expect(batch(text)).rejects.toThrow(
        "The user has not signed off the plan.",
      );
      expect(await readFile(eventsFile(project.root, "garden"))).toEqual(
        before,
      );
      await mark("signoff", { run: "garden" }, project.root);
      await expect(batch("mark build")).rejects.toThrow(
        "The user has not signed off the plan.",
      );
    },
  );

  it.each(["lite", "full"] as const)(
    "uses the recorded level for build and honors an explicit sign-off at %s",
    async (level) => {
      await appendEvent(project.root, "garden", {
        source: "cli",
        type: "host.started",
        branch: host.branch,
        resumed: false,
        level,
      });
      const build = () => mark("build", { run: "garden" }, project.root);
      if (level === "lite") {
        await expect(batch("mark signoff\nmark build")).rejects.toThrow(
          "Line 2:",
        );
        expect(await build()).toContain("phase build");
      } else {
        await expect(build()).rejects.toThrow("not signed off");
      }
      await mark("signoff", { run: "garden" }, project.root);
      await expect(build()).rejects.toThrow("not signed off");
      host.user_answers.push({
        task: "signoff",
        at: new Date().toISOString(),
      });
      await writeHost(project.root, host);
      expect(await batch("mark build")).toContain("phase build");
    },
  );

  it("applies an approved level set on the build mark itself", async () => {
    host.user_answers.push({
      task: "level",
      at: new Date().toISOString(),
    });
    await writeHost(project.root, host);
    expect(await batch("mark build --level lite")).toContain("phase build");
    await expect(
      mark("build", { run: "garden", level: "full" }, project.root),
    ).rejects.toThrow("only with the user's agreement");
  });

  it("requires an answer after the latest sign-off and cannot reuse it for a batch's new sign-off", async () => {
    host.user_answers = [{ task: "signoff", at: "2000-01-01T00:00:00.000Z" }];
    await writeHost(project.root, host);
    await mark("signoff", { run: "garden" }, project.root);
    await expect(batch("mark build")).rejects.toThrow(
      "The user has not signed off the plan.",
    );
    host.user_answers.push({ task: "signoff", at: new Date().toISOString() });
    await writeHost(project.root, host);
    expect(await batch("mark build")).toContain("phase build.");
    const before = await readFile(eventsFile(project.root, "garden"));
    await expect(batch("mark signoff\nmark build")).rejects.toThrow(
      "Line 2: The user has not signed off the plan.",
    );
    expect(await readFile(eventsFile(project.root, "garden"))).toEqual(before);
  });
});
