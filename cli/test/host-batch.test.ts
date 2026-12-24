import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { beforeEach, describe, expect, it } from "vitest";
import { mark, taskBatch } from "../src/commands/task.js";
import { eventsFile } from "../src/events/log.js";
import { type HostRecord, writeHost } from "../src/host/state.js";
import { setupHostProject } from "./helpers/host-project.js";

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
      probed: true,
      briefed: true,
      resumed: false,
      delivered: [],
      answers: [],
      answered: [],
      user_answers: [],
      checks_reported: null,
      reminders: 0,
      denied: [],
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
