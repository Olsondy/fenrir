import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { watch } from "../src/commands/watch.js";
import { readEvents } from "../src/events/log.js";
import {
  type AgentRecord,
  readRun,
  withRunLock,
  writeRun,
} from "../src/run/store.js";
import {
  expectLifecycle,
  setupDispatchProject,
  signalExitCode,
} from "./helpers/dispatch-project.js";
import { within, withinSeconds } from "./helpers/timing.js";

// What the monitor records about an agent, watching, and older run state, in
// this process; watch-process.test.ts has the checks that need the CLI as a
// process.
describe("dispatch, status and watch with a fake adapter", () => {
  const project = setupDispatchProject();
  let root: string;
  beforeEach(() => {
    root = project.root;
  });

  it("records the exit of an agent that quits without reading its prompt", async () => {
    project.launchArgs = ["--fake-ignore-stdin"];
    await project.configure();
    // Larger than a pipe buffer, so writing it meets the closed pipe.
    await writeFile(join(root, "task.txt"), "x".repeat(1024 * 1024));
    const agent = await project.completed(
      "early",
      await project.dispatch({ branch: "feat/early", run: "early" }),
    );
    expect(agent.exit_code).toBe(0);
    expect(agent.ended_at).not.toBeNull();
  });

  it.each(["codex", "claude", "agy"])(
    "records %s activity through the monitor",
    async (kind) => {
      await project.configure(kind);
      const agent = await project.completed(
        "kinds",
        await project.dispatch({ run: "kinds" }),
      );
      expect(agent.status).toBe("succeeded");
      await expectLifecycle(root, "kinds", agent.name);
      const commands = (await readEvents(root, "kinds")).filter(
        (event) =>
          event.type === "agent.activity" &&
          event.kind === "command" &&
          event.summary.includes("git status"),
      );
      expect(commands.length).toBeGreaterThan(0);
      const events = await readEvents(root, "kinds");
      const usage = events.flatMap((event) =>
        event.type === "agent.usage" ? [event.usage] : [],
      );
      expect(usage.at(-1)).toEqual(
        {
          codex: {
            input_tokens: 100,
            cached_input_tokens: 40,
            output_tokens: 10,
          },
          claude: {
            input_tokens: 20,
            cached_input_tokens: 15,
            output_tokens: 4,
            context_used: 20,
            cost: { amount: 0.1, currency: "USD" },
          },
          agy: {
            input_tokens: 70,
            cached_input_tokens: 20,
            output_tokens: 5,
            reasoning_tokens: 2,
          },
        }[kind],
      );
      expect(
        events.flatMap((event) =>
          event.type === "agent.model" ? [event.model] : [],
        ),
      ).toEqual(kind === "claude" ? ["fake-model"] : []);
    },
  );

  it.each(["codex", "claude", "agy"])(
    "passes the role's model to %s and records it on dispatch",
    async (kind) => {
      await project.configure(kind, "claude", "model-x");
      const agent = await project.completed(
        "models",
        await project.dispatch({ run: "models" }),
      );
      expect(agent.model).toBe("model-x");
      const receipt = JSON.parse(
        await readFile(join(agent.worktree, "receipt.json"), "utf8"),
      );
      const flag = kind === "codex" ? "-m" : "--model";
      expect(receipt.args[receipt.args.indexOf(flag) + 1]).toBe("model-x");
      const dispatched = (await readEvents(root, "models")).find(
        (event) => event.type === "agent.dispatched",
      );
      expect(dispatched).toMatchObject({ model: "model-x" });
    },
  );

  it.each([
    ["--fake-fail", 7],
    ["--fake-malformed", 0],
    ["--fake-signal", signalExitCode],
  ] as const)(
    "records failures and actual exit codes (%s)",
    async (flag, code) => {
      project.launchArgs = [flag];
      await project.configure();
      const agent = await project.completed("test", await project.dispatch());
      expect(agent.status).toBe("failed");
      expect(agent.exit_code).toBe(code);
    },
  );

  it("orders agent.reported after agent.exited when watch runs during the agent", async () => {
    const gate = join(root, "release");
    project.launchArgs = [`--fake-gate=${gate}`];
    await project.configure();
    const name = await project.dispatch({ run: "live" });
    await project.waitFor("live", name, (agent) => !!agent.session_id);
    const watching = watch({ run: "live", timeout: withinSeconds(0.5) }, root);
    await writeFile(gate, "");
    const watched = await watching;
    expect(watched.code).toBe(0);
    const types = await expectLifecycle(root, "live", name);
    expect(types.slice(-2)).toEqual(["agent.exited", "agent.reported"]);
  });

  it("returns an already completed event immediately, without requiring config", async () => {
    const agent = await project.completed("test", await project.dispatch());
    await rm(join(root, ".fenrir/config.yaml"));
    const result = await watch({ run: "test", timeout: "0" }, root);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.message).agent).toBe(agent.name);
  });

  it("returns when any agent finishes while another agent remains running", async () => {
    const gate = join(root, "release");
    project.launchArgs = [`--fake-gate=${gate}`];
    await project.configure();
    const slow = await project.dispatch({ branch: "feat/slow" });
    project.launchArgs = [];
    await project.configure();
    const fast = await project.completed(
      "test",
      await project.dispatch({ branch: "feat/fast" }),
    );
    const event = await watch({ run: "test", timeout: "0" }, root);
    expect(event.code).toBe(0);
    expect(JSON.parse(event.message).agent).toBe(fast.name);
    expect(
      (await readRun(root, "test")).agents.find((agent) => agent.name === slow)
        ?.status,
    ).toBe("running");
    await writeFile(gate, "");
    expect(JSON.parse((await watch({ run: "test" }, root)).message).agent).toBe(
      slow,
    );
  });

  it.each(["still running", "late completion", "zero timeout"] as const)(
    "honors the watch deadline under lock contention (%s)",
    async (scenario) => {
      await project.completed("test", await project.dispatch());
      const finished = await readRun(root, "test");
      if (scenario !== "zero timeout") {
        const running = structuredClone(finished);
        Object.assign(running.agents[0] as AgentRecord, {
          status: "running",
          ended_at: null,
          exit_code: null,
          pid: process.pid,
          monitor_pid: process.pid,
        });
        await withRunLock(root, () => writeRun(root, running));
      }
      let released = false;
      let release = () => {};
      const watchReturned = new Promise<void>((resolve) => {
        release = resolve;
      });
      const fallback = globalThis.setTimeout(() => release(), within(0.5));
      let holder = Promise.resolve();
      // The monitor may still hold the lock just after it recorded the exit,
      // so wait for the lock instead of creating its directory.
      await new Promise<void>((held, failed) => {
        holder = withRunLock(root, async () => {
          held();
          await watchReturned;
          if (scenario === "late completion") await writeRun(root, finished);
        }).finally(() => {
          released = true;
        });
        holder.catch(failed);
      });
      try {
        const result = await watch(
          { run: "test", timeout: scenario === "zero timeout" ? "0" : "0.1" },
          root,
        );
        expect(result.code).toBe(3);
        expect(result.message).toContain("Timed out");
        expect(released).toBe(false);
        expect((await readRun(root, "test")).agents[0]?.reported_at).toBeNull();
      } finally {
        globalThis.clearTimeout(fallback);
        release();
        await holder;
        if (scenario === "still running") {
          // Restore the real fake-agent completion even if a regression fails assertions.
          await withRunLock(root, () => writeRun(root, finished));
        }
      }
      expect((await readRun(root, "test")).agents[0]?.reported_at).toBeNull();
      if (scenario !== "still running") {
        const later = await watch({ run: "test", timeout: "0" }, root);
        expect(later.code).toBe(0);
        expect(JSON.parse(later.message).agent).toBe(finished.agents[0]?.name);
      }
    },
  );

  it("reads legacy run state and immediately reports an empty run", async () => {
    const agent = await project.completed("test", await project.dispatch());
    const file = join(root, ".fenrir/runs/test/run.json");
    const legacy = JSON.parse(await readFile(file, "utf8"));
    delete legacy.agents[0].reported_at;
    delete legacy.agents[0].monitor_pid;
    await writeFile(file, JSON.stringify(legacy));
    expect(JSON.parse((await watch({ run: "test" }, root)).message).agent).toBe(
      agent.name,
    );
    await writeFile(file, JSON.stringify({ id: "test", agents: [] }));
    const empty = await watch({ run: "test" }, root);
    expect(empty.code).toBe(0);
    expect(empty.message).toContain("No agents running or unreported");
  });

  it("recovers legacy state with a null pid left behind during startup", async () => {
    await project.completed("test", await project.dispatch());
    const file = join(root, ".fenrir/runs/test/run.json");
    const legacy = JSON.parse(await readFile(file, "utf8"));
    Object.assign(legacy.agents[0], {
      status: "running",
      pid: null,
      exit_code: null,
      ended_at: null,
      started_at: new Date(Date.now() - 20_000).toISOString(),
    });
    delete legacy.agents[0].reported_at;
    delete legacy.agents[0].monitor_pid;
    await writeFile(file, JSON.stringify(legacy));
    const recovered = await watch(
      { run: "test", timeout: withinSeconds(0.5) },
      root,
    );
    expect(recovered.code).toBe(2);
    expect(JSON.parse(recovered.message)).toMatchObject({
      status: "failed",
      exit_code: null,
    });
  });

  // "-1" is in watch-process.test.ts, with the exit code and the output.
  it.each(["NaN", "Infinity", "", "1e309"])(
    "rejects invalid watch timeout %j",
    async (timeout) => {
      await expect(watch({ run: "test", timeout }, root)).rejects.toThrow(
        "Invalid timeout",
      );
    },
  );
});
