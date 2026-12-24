import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { beforeEach, describe, expect, it } from "vitest";
import { watch } from "../src/commands/watch.js";
import { readEvents } from "../src/events/log.js";
import { readRun, withRunLock } from "../src/run/store.js";
import {
  setupDispatchProject,
  signalExitCode,
} from "./helpers/dispatch-project.js";
import { withinSeconds } from "./helpers/timing.js";

// What only a real process shows: exit codes, stdout and stderr, and watchers
// that share nothing with the dispatch or with each other.
describe("dispatch, status and watch with a fake adapter", () => {
  const project = setupDispatchProject();
  let root: string;
  beforeEach(() => {
    root = project.root;
  });

  it("keeps the agent and the watch result when the event log cannot be written", async () => {
    const gate = join(root, "release");
    project.launchArgs = [`--fake-gate=${gate}`];
    await project.configure();
    const name = await project.dispatch({ run: "blocked" });
    await project.waitFor("blocked", name, (agent) => !!agent.session_id);
    // A directory where the log should be: every later append fails.
    const log = join(root, ".fenrir/runs/blocked/events.jsonl");
    await rm(log);
    await mkdir(log);
    await writeFile(gate, "");
    const agent = await project.completed("blocked", name);
    expect(agent.status).toBe("succeeded");
    expect(await readFile(agent.log, "utf8")).toContain(
      "fenrir: event log write failed",
    );
    const watched = await project.cli(["watch", "--run", "blocked"]);
    expect(watched.code).toBe(0);
    expect(JSON.parse(watched.stdout)).toMatchObject({
      agent: name,
      status: "succeeded",
    });
    expect(watched.stderr).toContain("fenrir: event log write failed");
  });

  it("watches from a restarted host in a linked worktree and reports within ten seconds", async () => {
    const gate = join(root, "release");
    project.launchArgs = [`--fake-gate=${gate}`];
    await project.configure();
    const result = await project.cli(project.dispatchArgs("feat/task"));
    expect(result.code).toBe(0);
    const agent = await project.waitFor(
      "test",
      result.stdout.trim(),
      (entry) => !!entry.session_id,
    );
    // A new CLI process has no in-memory relationship with dispatch or its child.
    let returned = false;
    const watching = project
      .cli(["watch", "--run", "test", "--timeout", "15"], agent.worktree)
      .then((value) => {
        returned = true;
        return value;
      });
    await setTimeout(500);
    expect(returned).toBe(false);
    const ended = Date.now();
    await writeFile(gate, "");
    const event = await watching;
    expect(Date.now() - ended).toBeLessThan(10_000);
    expect(event.code).toBe(0);
    expect(event.stderr).toBe("");
    expect(event.stdout.trim().split("\n")).toHaveLength(1);
    expect(JSON.parse(event.stdout)).toEqual({
      run: "test",
      agent: agent.name,
      role: "worker",
      kind: "codex",
      exit_code: 0,
      status: "succeeded",
      session_id: "fake-session",
      final_message_file: agent.final_message_file,
      log: agent.log,
    });
    const stored = (await readRun(root, "test")).agents[0];
    expect(stored?.reported_at).not.toBeNull();
    expect(stored?.status).toBe("succeeded");
    expect(await readFile(agent.final_message_file, "utf8")).toBe("completed");
    const again = await project.cli(["watch", "--run", "test"]);
    expect(again.code).toBe(0);
    expect(again.stdout).toContain("No agents running or unreported");
  });

  it.each([
    ["--fake-fail", 7],
    ["--fake-malformed", 0],
    ["--fake-signal", signalExitCode],
  ] as const)(
    "returns exit 2 and preserves failed agent exit code (%s)",
    async (flag, code) => {
      project.launchArgs = [flag];
      await project.configure();
      await project.completed("test", await project.dispatch());
      const result = await project.cli(["watch", "--run", "test"]);
      expect(result.code).toBe(2);
      expect(result.stderr).toBe("");
      expect(JSON.parse(result.stdout)).toMatchObject({
        status: "failed",
        exit_code: code,
      });
    },
  );

  it("times out without consuming an event and can watch it later", async () => {
    const gate = join(root, "release");
    project.launchArgs = [`--fake-gate=${gate}`];
    await project.configure();
    await project.dispatch();
    const timeout = await project.cli([
      "watch",
      "--run",
      "test",
      "--timeout",
      withinSeconds(0.05),
    ]);
    expect(timeout.code).toBe(3);
    expect(timeout.stdout).toBe("");
    expect(timeout.stderr).toContain("Timed out");
    const running = (await readRun(root, "test")).agents[0];
    expect(running?.status).toBe("running");
    expect(running?.reported_at).toBeNull();
    await writeFile(gate, "");
    expect((await watch({ run: "test" }, root)).code).toBe(0);
  });

  it("claims distinct events across concurrent watchers and resets reporting on resume", async () => {
    const first = await project.completed(
      "test",
      await project.dispatch({ branch: "feat/one" }),
    );
    const second = await project.completed(
      "test",
      await project.dispatch({ branch: "feat/two" }),
    );
    const results = await Promise.all([
      project.cli(["watch", "--run", "test"]),
      project.cli(["watch", "--run", "test"]),
    ]);
    expect(results.map((result) => result.code)).toEqual([0, 0]);
    expect(
      new Set(results.map((result) => JSON.parse(result.stdout).agent)),
    ).toEqual(new Set([first.name, second.name]));
    const resumed = await project.completed(
      "test",
      await project.dispatch({ branch: "feat/one", resume: first.name }),
    );
    expect(resumed.reported_at).toBeNull();
    const event = JSON.parse((await watch({ run: "test" }, root)).message);
    expect(event.agent).toBe(first.name);
    expect(event.final_message_file).toBe(resumed.final_message_file);
    expect((await watch({ run: "test" }, root)).message).toContain(
      "No agents running or unreported",
    );
  });

  it("recovers stale running state when both the fake agent and monitor disappear", async () => {
    project.launchArgs = [`--fake-gate=${join(root, "release")}`];
    await project.configure();
    const agent = await project.waitFor(
      "test",
      await project.dispatch(),
      (entry) => !!entry.session_id,
    );
    expect(agent.monitor_pid).toBeGreaterThan(0);
    await withRunLock(root, async () => {});
    process.kill(agent.monitor_pid as number, "SIGKILL");
    process.kill(agent.pid as number, "SIGKILL");
    const recovered = await project.cli([
      "watch",
      "--run",
      "test",
      "--timeout",
      withinSeconds(0.5),
    ]);
    expect(recovered.code).toBe(2);
    expect(JSON.parse(recovered.stdout)).toMatchObject({
      agent: agent.name,
      status: "failed",
      exit_code: null,
    });
    expect(await readFile(agent.final_message_file, "utf8")).toContain(
      "without recording completion",
    );
    expect((await readRun(root, "test")).agents[0]?.ended_at).not.toBeNull();
    expect(
      (await readEvents(root, "test")).filter(
        (event) => event.type === "agent.exited",
      ),
    ).toMatchObject([{ agent: agent.name, recovered: true, exit_code: null }]);
  });

  it("handles an unnamed run, missing explicit runs, invalid ids and corrupt state", async () => {
    const unnamed = await project.cli(["watch"]);
    expect(unnamed.code).toBe(1);
    expect(unnamed.stderr).toContain("--run");
    expect((await project.cli(["watch", "--run", "missing"])).code).toBe(1);
    expect((await project.cli(["watch", "--run", "../escape"])).code).toBe(1);
    await project.completed("test", await project.dispatch());
    await writeFile(join(root, ".fenrir/runs/test/run.json"), "{broken");
    const corrupt = await project.cli(["watch", "--run", "test"]);
    expect(corrupt.code).toBe(1);
    expect(corrupt.stderr).toContain("Cannot read run");
  });

  // The other invalid values are in watch.test.ts, without a process.
  it.each(["-1"])("rejects invalid watch timeout %j", async (timeout) => {
    const result = await project.cli([
      "watch",
      "--run",
      "test",
      "--timeout",
      timeout,
    ]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("Invalid timeout");
    expect(result.stdout).toBe("");
  });
});
