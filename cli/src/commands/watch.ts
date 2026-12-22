import { writeFile } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { setTimeout } from "node:timers/promises";
import { appendEvent } from "../events/log.js";
import type { NewEvent } from "../events/schema.js";
import { isManaged } from "../host/state.js";
import { selectRun } from "../run/select.js";
import {
  projectPaths,
  RunLockTimeoutError,
  readRun,
  withRunLock,
  writeRun,
} from "../run/store.js";

export interface WatchOptions {
  run?: string;
  timeout?: string;
}

export interface WatchResult {
  message: string;
  code: 0 | 2 | 3;
  /** Printed on stderr; the event log could not record this step. */
  warning?: string;
}

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    if ((error as NodeJS.ErrnoException).code === "EPERM") return true;
    throw error;
  }
}

export async function watch(
  options: WatchOptions,
  cwd = process.cwd(),
): Promise<WatchResult> {
  const { root } = await projectPaths(cwd);
  const id = selectRun(root, options.run);
  if (await isManaged(root, id)) {
    throw new Error(
      `Run "${id}" has a managed host, and each agent exit is reported once. The host ends its turn and is woken; to follow the run, use fenrir host wait --run ${id}.`,
    );
  }
  return watchRun(root, id, options);
}

/** Waits for the next agent exit of a run and marks it reported. */
export async function watchRun(
  root: string,
  id: string,
  options: Pick<WatchOptions, "timeout">,
): Promise<WatchResult> {
  const seconds =
    options.timeout === undefined ? undefined : Number(options.timeout);
  if (
    seconds !== undefined &&
    (!options.timeout?.trim() || !Number.isFinite(seconds) || seconds < 0)
  ) {
    throw new Error(
      "Invalid timeout. Use a finite, non-negative number of seconds.",
    );
  }
  const deadline =
    seconds === undefined ? Infinity : performance.now() + seconds * 1000;
  // Older run records have no monitor pid. Give their monitor time to commit
  // completion after the vendor process disappears before recovering the record.
  const missingSince = new Map<string, number>();
  // The event log is for observation; run.json stays authoritative, so a
  // failed event write is reported but never changes the watch result.
  const failures: string[] = [];
  const record = (event: NewEvent) =>
    appendEvent(root, id, event).catch((error: unknown) => {
      failures.push(error instanceof Error ? error.message : String(error));
    });
  const withWarning = (result: WatchResult): WatchResult =>
    failures.length > 0
      ? {
          ...result,
          warning: `fenrir: event log write failed: ${failures.join("; ")}`,
        }
      : result;
  const timedOut = (): WatchResult => ({
    message: `Timed out waiting for an agent in run "${id}".`,
    code: 3,
  });
  const checkDeadline = () => {
    // Zero permits one state check if the lock is immediately available.
    if (seconds !== 0 && performance.now() >= deadline) {
      throw new RunLockTimeoutError();
    }
  };
  for (;;) {
    if (seconds !== 0 && performance.now() >= deadline) return timedOut();
    const result = await withRunLock(
      root,
      async (): Promise<WatchResult | null> => {
        checkDeadline();
        const run = await readRun(root, id);
        checkDeadline();
        for (const agent of run.agents) {
          if (agent.status !== "running") continue;
          if (agent.pid !== null && processExists(agent.pid)) {
            missingSince.delete(agent.name);
            continue;
          }
          if (agent.monitor_pid && processExists(agent.monitor_pid)) continue;
          if (!agent.monitor_pid) {
            if (
              agent.pid === null &&
              Date.now() - Date.parse(agent.started_at) < 10_000
            )
              continue;
            const since = missingSince.get(agent.name) ?? performance.now();
            missingSince.set(agent.name, since);
            if (performance.now() - since < 1000) continue;
          }
          // A non-parent watcher cannot recover the actual exit code. Fail closed
          // rather than inferring success from a partial or interleaved log.
          await writeFile(
            agent.final_message_file,
            "Agent process and monitor exited without recording completion; exit code is unavailable.\n",
            { mode: 0o600 },
          );
          agent.status = "failed";
          agent.exit_code = null;
          agent.ended_at = new Date().toISOString();
          await writeRun(root, run);
          await record({
            source: "cli",
            type: "agent.exited",
            agent: agent.name,
            attempt: agent.attempt ?? 1,
            status: "failed",
            exit_code: null,
            recovered: true,
          });
        }
        const agent = run.agents.find(
          (entry) => entry.status !== "running" && entry.reported_at === null,
        );
        if (agent) {
          checkDeadline();
          agent.reported_at = new Date().toISOString();
          await writeRun(root, run);
          await record({
            source: "cli",
            type: "agent.reported",
            agent: agent.name,
            attempt: agent.attempt ?? 1,
          });
          return {
            message: JSON.stringify({
              run: id,
              agent: agent.name,
              role: agent.role,
              kind: agent.kind,
              exit_code: agent.exit_code,
              status: agent.status,
              session_id: agent.session_id,
              final_message_file: agent.final_message_file,
              log: agent.log,
            }),
            code: agent.status === "succeeded" ? 0 : 2,
          };
        }
        if (!run.agents.some((entry) => entry.status === "running")) {
          return {
            message: `No agents running or unreported in run "${id}".`,
            code: 0,
          };
        }
        return null;
      },
      { deadline },
    ).catch((error: unknown) => {
      if (error instanceof RunLockTimeoutError) return timedOut();
      throw error;
    });
    if (result) return withWarning(result);
    const remaining = deadline - performance.now();
    if (remaining <= 0) {
      return timedOut();
    }
    await setTimeout(Math.min(250, remaining));
  }
}
