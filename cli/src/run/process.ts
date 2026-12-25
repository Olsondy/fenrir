import { performance } from "node:perf_hooks";
import type { AgentRecord } from "./store.js";

/** True while a process with this id runs, also one that belongs to another user. */
export function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    if ((error as NodeJS.ErrnoException).code === "EPERM") return true;
    throw error;
  }
}

/** Read-only liveness, including time for startup and legacy completion writes. Use one instance per run. */
export class AgentLiveness {
  private readonly missingSince = new Map<string, number>();

  isRunning(
    agent: Pick<
      AgentRecord,
      "name" | "status" | "pid" | "monitor_pid" | "started_at"
    >,
    now = Date.now(),
    monotonic = performance.now(),
  ): boolean {
    if (agent.status !== "running") return false;
    if (agent.pid !== null && processExists(agent.pid)) {
      this.missingSince.delete(agent.name);
      return true;
    }
    if (agent.monitor_pid && processExists(agent.monitor_pid)) return true;
    if (agent.monitor_pid) return false;
    if (agent.pid === null && now - Date.parse(agent.started_at) < 10_000)
      return true;
    const since = this.missingSince.get(agent.name) ?? monotonic;
    this.missingSince.set(agent.name, since);
    return monotonic - since < 1000;
  }
}
