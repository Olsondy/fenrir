import { mkdir, readFile, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { describe, expect, it, vi } from "vitest";
import { dispatch } from "../src/commands/dispatch.js";
import {
  hostCheck,
  hostResume,
  hostStart,
  hostStop,
} from "../src/commands/host.js";
import { watch } from "../src/commands/watch.js";
import { readEvents } from "../src/events/log.js";
import { readHost, supervisorAlive, writeHost } from "../src/host/state.js";
import { processExists } from "../src/run/process.js";
import { readRunOrEmpty, withRunLock, writeRun } from "../src/run/store.js";
import { setupHostProject } from "./helpers/host-project.js";
import { scriptName, withPath } from "./helpers/platform.js";
import { holdWorktrees } from "./helpers/slow-worktree.js";
import { within } from "./helpers/timing.js";

describe("a managed host, from start to close", () => {
  const project = setupHostProject();
  it("reloads host model and effort between consecutive turns and records each argv choice", async () => {
    await project.configure({ model: "model-one", effort: "low" });
    await project.start("effort-change");
    expect(await project.wait()).toMatchObject({ state: "waiting-user" });
    const prompts = await project.prompts();
    expect(prompts).toHaveLength(2);
    for (const [index, model, effort] of [
      [0, "model-one", "low"],
      [1, "model-two", "high"],
    ] as const) {
      const args = prompts[index]?.args ?? [];
      expect(
        args.slice(args.indexOf("--model"), args.indexOf("--model") + 2),
      ).toEqual(["--model", model]);
      expect(
        args.slice(args.indexOf("--effort"), args.indexOf("--effort") + 2),
      ).toEqual(["--effort", effort]);
      expect(args.filter((arg) => arg === "--effort")).toHaveLength(1);
    }
    expect(prompts.map((entry) => entry.resumed)).toEqual([false, true]);
    expect(
      (await readEvents(project.root, "garden")).filter(
        (event) => event.type === "host.turn_started",
      ),
    ).toMatchObject([
      { turn: 1, model: "model-one", effort: "low" },
      { turn: 2, model: "model-two", effort: "high" },
    ]);
  });

  it("records host model and effort from launch args without adding them twice", async () => {
    const launch_args = [
      "--permission-mode",
      "default",
      "--model=from-args",
      "--effort=high",
    ];
    await project.configure({ launch_args });
    await project.start("repeat");
    expect(await project.wait()).toMatchObject({ state: "waiting-user" });
    const prompts = await project.prompts();
    expect(prompts).toHaveLength(2);
    for (const { args } of prompts) {
      expect(args.slice(0, launch_args.length)).toEqual(launch_args);
      expect(args.filter((arg) => arg.startsWith("--model"))).toEqual([
        "--model=from-args",
      ]);
      expect(args.filter((arg) => arg.startsWith("--effort"))).toEqual([
        "--effort=high",
      ]);
    }
    expect(
      (await readEvents(project.root, "garden")).filter(
        (event) => event.type === "host.turn_started",
      ),
    ).toMatchObject([
      { turn: 1, model: "from-args", effort: "high" },
      { turn: 2, model: "from-args", effort: "high" },
    ]);
  });

  it("wakes the host for an agent and an answer, and closes it after the checks", async () => {
    await project.start("work");
    await expect(watch({ run: "garden" }, project.root)).rejects.toThrow(
      "host wait",
    );
    await project.signOff();
    const question = await project.wait();
    expect(question).toMatchObject({
      state: "waiting-user",
      questions: [{ task: "merge", text: "Merge feat/task?" }],
    });
    // No process waits for the user.
    expect((await readHost(project.root, "garden"))?.supervisor).toBeNull();
    await project.answer();
    expect(await project.wait()).toMatchObject({
      state: "closed",
      summary_file: ".fenrir/runs/garden/summary.md",
    });
    const sent = await project.prompts();
    expect(sent.map((entry) => entry.resumed)).toEqual([
      false,
      true,
      true,
      true,
      true,
      true,
    ]);
    expect(sent.every((entry) => entry.nested === null)).toBe(true);
    expect(sent[1]?.prompt).toContain("Change one file.");
    expect(sent[3]?.prompt).toContain('"status":"succeeded"');
    expect(sent[4]?.prompt).toContain("Yes, merge it.");
    expect(sent[5]?.prompt).toContain("summary.md is missing");
    const events = await readEvents(project.root, "garden");
    for (const { args } of sent)
      expect(args.some((arg) => arg.includes("effort"))).toBe(false);
    const starts = events.filter((event) => event.type === "host.turn_started");
    expect(starts).toHaveLength(sent.length);
    for (const event of starts) {
      expect(event).not.toHaveProperty("model");
      expect(event).not.toHaveProperty("effort");
    }
    expect(events.at(-1)).toMatchObject({
      type: "host.closed",
      status: "done",
    });
    // The vendor reports a session total; each turn records its own share.
    expect(
      events.flatMap((event) =>
        event.type === "host.turn_ended" ? [event.usage?.cost?.amount] : [],
      ),
    ).toEqual([0.1, 0, 0, 0, 0, 0]);
    // The next run can start now, and gets the summary's path.
    await hostStart(
      {
        run: "orchard",
        branch: "feat/next",
        promptFile: "requirement.txt",
        afterRun: "garden",
      },
      project.root,
    );
    await hostStop({ run: "orchard", reason: "test over" }, project.root);
  });

  it.each(["docs", "code"])(
    "builds lite %s without sign-off and waits for CI and any review before merge",
    async (kind) => {
      const gate = join(project.root, "gate");
      project.launchArgs = [`--fake-card-gates=${gate}`];
      await project.configure();
      await writeFile(`${gate}-1`, "");
      await writeFile(
        join(project.root, ".git/info/exclude"),
        "\n/receipt.json\n",
        { flag: "a" },
      );
      await writeFile(
        join(project.root, scriptName("gh")),
        `#!/usr/bin/env node
const fs = require("node:fs");
const head = fs.existsSync("pr-head") ? fs.readFileSync("pr-head", "utf8") : null;
const passed = fs.existsSync("ci-passed");
if (process.argv[2] === "api") console.log("0");
else console.log(JSON.stringify(head ? [{
  number: 7, state: fs.existsSync("merged") ? "MERGED" : "OPEN",
  url: "https://github.com/acme/garden/pull/7",
  headRefOid: head, baseRefName: "main", isCrossRepository: false,
  statusCheckRollup: [{ name: "tests", status: passed ? "COMPLETED" : "IN_PROGRESS", conclusion: passed ? "SUCCESS" : null }],
}] : []));
`,
        { mode: 0o755 },
      );
      const env = withPath(project.root);
      vi.stubEnv("PATH", env.PATH);
      vi.stubEnv("PATHEXT", env.PATHEXT);
      await project.git(
        "remote",
        "add",
        "origin",
        "https://github.com/acme/garden.git",
      );

      await project.start(`lite-${kind}`, "lite");
      const events = () => readEvents(project.root, "garden");
      await expect
        .poll(
          async () =>
            (await events()).some(
              (event) => event.type === "phase.marked" && event.phase === "ci",
            ),
          { timeout: within(0.5) },
        )
        .toBe(true);
      expect(await hostCheck({ run: "garden" }, project.root)).toMatchObject({
        code: 2,
        message: expect.stringContaining("Checks pending: tests"),
      });
      const agents = (await readRunOrEmpty(project.root, "garden")).agents;
      expect(agents.map(({ task, status }) => ({ task, status }))).toEqual([
        { task: "card", status: "succeeded" },
        ...(kind === "code" ? [{ task: "review", status: "running" }] : []),
      ]);
      await writeFile(join(project.root, "ci-passed"), "");
      if (kind === "code") await writeFile(`${gate}-2`, "");
      expect(await project.wait()).toMatchObject({
        state: "waiting-user",
        questions: [{ task: "merge", text: "Merge the lite PR?" }],
      });
      expect(
        (await events())
          .filter((event) => event.type === "phase.marked")
          .map((event) => event.phase),
      ).toEqual(
        kind === "code"
          ? ["build", "review", "ci", "merge"]
          : ["build", "ci", "merge"],
      );
      const ready = await hostCheck({ run: "garden" }, project.root);
      expect(ready.code, ready.message).toBe(0);
      await writeFile(join(project.root, "merged"), "");
      await project.answer();
      expect(await project.wait()).toMatchObject({ state: "closed" });
    },
  );

  it("prepares the worktree without the state lock, and still starts one host", async () => {
    const held = await holdWorktrees(project.root, "task");
    try {
      const first = project.start("work");
      await held.task.started();
      await withRunLock(project.root, async () => {
        expect(await readHost(project.root, "garden")).toBeNull();
      });
      const second = expect(
        hostStart(
          { run: "orchard", branch: "feat/b", promptFile: "requirement.txt" },
          project.root,
        ),
      ).rejects.toThrow('Run "garden" still has an open host');
      await held.task.release();
      await first;
      await second;
      expect(await readHost(project.root, "orchard")).toBeNull();
    } finally {
      await held.task.release();
    }
  });

  it("checks the sign-off again after the preparation", async () => {
    await project.start("work");
    const host = await readHost(project.root, "garden");
    if (!host) throw new Error("The host was not recorded.");
    const held = await holdWorktrees(project.root, "early");
    try {
      const pending = expect(
        dispatch(
          {
            run: "orchard",
            role: "builder",
            branch: "feat/early",
            promptFile: "requirement.txt",
          },
          project.root,
        ),
      ).rejects.toThrow('Run "orchard" is not in the build phase');
      // The preparation has begun, so the checks before it found no host.
      await held.early.started();
      await mkdir(join(project.root, ".fenrir/runs/orchard"), {
        recursive: true,
      });
      await withRunLock(project.root, () =>
        writeHost(project.root, { ...host, run: "orchard", state: "stopped" }),
      );
      await held.early.release();
      await pending;
      expect((await readRunOrEmpty(project.root, "orchard")).agents).toEqual(
        [],
      );
    } finally {
      await held.early.release();
    }
  });

  it("refuses a run id that was taken during the preparation", async () => {
    const held = await holdWorktrees(project.root, "task");
    try {
      const pending = expect(project.start("work")).rejects.toThrow(
        'Run "garden" already exists',
      );
      await held.task.started();
      await withRunLock(project.root, () =>
        writeRun(project.root, { id: "garden", agents: [] }),
      );
      await held.task.release();
      await pending;
      expect(await readHost(project.root, "garden")).toBeNull();
    } finally {
      await held.task.release();
    }
  });

  it("blocks when the preflight fails, and checks again on resume", async () => {
    await project.start("no-git");
    const event = await project.wait();
    expect(event).toMatchObject({ state: "blocked", reason: "preflight" });
    expect(event.note).toContain("git status --short");
    vi.stubEnv("FENRIR_FAKE_HOST", "denied");
    await hostResume({ run: "garden" }, project.root);
    expect(await project.wait()).toMatchObject({
      state: "blocked",
      reason: "permission",
      denied: ["Bash: pnpm test"],
    });
    expect((await project.prompts()).map((entry) => entry.resumed)).toEqual([
      false,
      false,
      true,
    ]);
  });

  it("blocks on a question that an answer did not settle", async () => {
    await project.start("repeat");
    expect(await project.wait()).toMatchObject({ state: "waiting-user" });
    await expect(hostResume({ run: "garden" }, project.root)).rejects.toThrow(
      "waits for the user",
    );
    await project.answer();
    expect(await project.wait()).toMatchObject({
      state: "blocked",
      reason: "no-progress",
    });
  });

  it("keeps an agent's result when the supervisor dies, and one host per project", async () => {
    project.launchArgs = [`--fake-gate=${join(project.root, "release")}`];
    await project.configure();
    await project.start("lost");
    await project.signOff();
    const deadline = Date.now() + within(0.5);
    for (;;) {
      const host = await readHost(project.root, "garden");
      const agent = (await readRunOrEmpty(project.root, "garden")).agents[0];
      if (
        host?.state === "waiting-agent" &&
        typeof agent?.monitor_pid === "number" &&
        typeof agent.pid === "number"
      )
        break;
      if (Date.now() > deadline) throw new Error("The agent did not start.");
      await setTimeout(50);
    }
    await expect(
      hostStart(
        { run: "orchard", branch: "feat/b", promptFile: "requirement.txt" },
        project.root,
      ),
    ).rejects.toThrow('Run "garden" still has an open host');
    const beat = join(project.root, ".fenrir/runs/garden/host.beat");
    const pid = Number(await readFile(beat, "utf8"));
    process.kill(pid, "SIGKILL");
    while (processExists(pid)) {
      if (Date.now() > deadline)
        throw new Error("The supervisor did not stop.");
      await setTimeout(20);
    }
    await writeFile(join(project.root, "release"), "");
    while (
      (await readRunOrEmpty(project.root, "garden")).agents[0]?.status !==
      "succeeded"
    ) {
      if (Date.now() > deadline)
        throw new Error(
          "The agent did not finish after its supervisor stopped.",
        );
      await setTimeout(20);
    }
    await utimes(beat, 0, 0);
    expect(await supervisorAlive(project.root, "garden")).toBe(false);
    expect(await project.wait()).toMatchObject({ state: "interrupted" });
    await hostResume({ run: "garden" }, project.root);
    expect(await project.wait()).toMatchObject({ state: "waiting-user" });
    const last = (await project.prompts()).at(-1)?.prompt;
    expect(last).toContain("The run was interrupted");
    expect(last).toContain('"status":"succeeded"');
  });
});
