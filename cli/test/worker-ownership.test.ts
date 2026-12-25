import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startQueuedAgent } from "../src/commands/dispatch.js";
import { readEvents } from "../src/events/log.js";
import { startDetached } from "../src/run/detached.js";
import {
  type AgentRecord,
  readRun,
  withRunLock,
  writeRun,
} from "../src/run/store.js";
import { runWorker, type WorkerTask } from "../src/run/worker.js";

vi.mock("../src/run/store.js", { spy: true });
vi.mock("../src/run/detached.js", { spy: true });
vi.mock("node:child_process", { spy: true });

describe("attempt ownership after a duplicate monitor start", () => {
  let root: string;
  let agent: AgentRecord;
  let task: WorkerTask;
  const owner = process.pid + 1;
  const save = (changes: Partial<AgentRecord> = {}) =>
    withRunLock(root, () =>
      writeRun(root, { id: "garden", agents: [{ ...agent, ...changes }] }),
    );

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "fenrir-owner-"));
    const directory = join(root, ".fenrir/runs/garden");
    await mkdir(directory, { recursive: true });
    agent = {
      name: "agent-one",
      role: "worker",
      kind: "codex",
      session_id: null,
      pid: null,
      monitor_pid: null,
      worktree: root,
      log: join(directory, "agent.log"),
      status: "running",
      exit_code: null,
      started_at: new Date().toISOString(),
      ended_at: null,
      reported_at: null,
      final_message_file: join(directory, "final.txt"),
      task: "one",
      attempt: 1,
      queue_id: "queued-one",
      pending_dispatch: {
        command: ["unused-agent"],
        branch: "feat/work",
        resumed: false,
        sent: { file: "sent.txt", excerpt: "work", chars: 4, start: 0, end: 4 },
      },
    };
    task = { root, run: "garden", agent, command: ["unused-agent"] };
    await save();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(root, { recursive: true, force: true });
  });

  it.each([false, true])(
    "passes env to spawn only for a recorded home (present: %s)",
    async (hasHome) => {
      if (hasHome) {
        agent.home = "account";
        agent.home_path = join(root, "account");
      }
      task.command = [process.execPath, "-e", "process.stdout.write('{}\\n')"];
      await save();
      // The test runner owns this IPC channel, not a detached monitor.
      const send = process.send
        ? vi.spyOn(process, "send").mockImplementation(() => true)
        : undefined;
      try {
        await runWorker(task);
      } finally {
        send?.mockRestore();
      }
      const options = vi.mocked(spawn).mock.calls.at(-1)?.[2];
      if (hasHome) expect(options?.env?.CODEX_HOME).toBe(agent.home_path);
      else expect(options).not.toHaveProperty("env");
    },
  );

  it.each([
    { monitor_pid: owner },
    { monitor_pid: owner, status: "succeeded" as const },
    { monitor_pid: null, attempt: 2 },
  ])(
    "ignores a pre-claim read failure for another owner or attempt: %j",
    async (changes) => {
      await save(changes);
      const before = await readRun(root, "garden");
      vi.mocked(readRun).mockRejectedValueOnce(new Error("claim read failed"));
      await expect(runWorker(task)).rejects.toThrow("claim read failed");
      expect(await readRun(root, "garden")).toEqual(before);
      expect(await readEvents(root, "garden")).toEqual([]);
    },
  );

  it.each([
    { monitor_pid: owner },
    { monitor_pid: owner, status: "succeeded" as const },
    { monitor_pid: null, attempt: 2 },
  ])(
    "ignores a rejected detached start after another owner or attempt wins: %j",
    async (changes) => {
      vi.mocked(startDetached).mockImplementationOnce(async () => {
        await save(changes);
        throw new Error("second start failed");
      });
      await expect(
        startQueuedAgent(root, "garden", agent),
      ).resolves.toBeUndefined();
      expect((await readRun(root, "garden")).agents[0]).toMatchObject(changes);
      expect(await readEvents(root, "garden")).toMatchObject([
        { type: "agent.dispatched", attempt: 1 },
      ]);
    },
  );

  it("records a failed detached start only while the same attempt remains unclaimed", async () => {
    vi.mocked(startDetached).mockRejectedValueOnce(new Error("start failed"));
    await expect(startQueuedAgent(root, "garden", agent)).rejects.toThrow(
      "start failed",
    );
    expect((await readRun(root, "garden")).agents[0]).toMatchObject({
      status: "failed",
      monitor_pid: null,
      attempt: 1,
    });
    expect(await readEvents(root, "garden")).toMatchObject([
      { type: "agent.dispatched" },
      { type: "agent.exited", status: "failed", attempt: 1 },
    ]);
  });

  it("records a pre-claim failure when nobody claimed the attempt", async () => {
    vi.mocked(readRun).mockRejectedValueOnce(new Error("claim read failed"));
    await expect(runWorker(task)).rejects.toThrow("claim read failed");
    expect((await readRun(root, "garden")).agents[0]?.status).toBe("failed");
    expect(await readEvents(root, "garden")).toMatchObject([
      { type: "agent.exited", status: "failed", attempt: 1 },
    ]);
  });
});
