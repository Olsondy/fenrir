import { join } from "node:path";
import { EventReader } from "../events/reader.js";
import { isFinished, readHost } from "../host/state.js";
import { AgentLiveness } from "../run/process.js";
import { readRunOrEmpty, runDirectory } from "../run/store.js";
import { listRunIds } from "./reader.js";

export const boardIdleMs = 30 * 60_000;

/** Each uninterrupted read error gets one grace period. */
export class BoardIdle {
  private readonly errors = new Map<string, number>();
  private readonly runs = new Map<
    string,
    { events: EventReader; liveness: AgentLiveness }
  >();
  private idleSince: number | undefined;
  constructor(
    private readonly root: string,
    private readonly duration = boardIdleMs,
  ) {}

  async expired(pages: number, now = Date.now()): Promise<boolean> {
    if (pages > 0) {
      this.pageConnected();
      return false;
    }
    let open = false;
    const check = async (id: string) => {
      try {
        const host = await readHost(this.root, id);
        if (host) {
          this.errors.delete(id);
          return !isFinished(host.state);
        }
        const run = await readRunOrEmpty(this.root, id);
        let state = this.runs.get(id);
        if (!state) {
          state = {
            events: new EventReader(
              join(runDirectory(this.root, id), "events.jsonl"),
            ),
            liveness: new AgentLiveness(),
          };
          this.runs.set(id, state);
        }
        const { events, liveness } = state;
        await events.poll();
        const open =
          run.agents.some((agent) => liveness.isRunning(agent, now)) ||
          (events.latestAt !== null && now - events.latestAt < this.duration);
        this.errors.delete(id);
        return open;
      } catch {
        const first = this.errors.get(id) ?? now;
        this.errors.set(id, first);
        return now - first < this.duration;
      }
    };
    try {
      const ids = new Set(await listRunIds(this.root));
      this.errors.delete("");
      for (const id of this.runs.keys()) if (!ids.has(id)) this.runs.delete(id);
      for (const id of this.errors.keys())
        if (!ids.has(id)) this.errors.delete(id);
      for (const id of ids) if (await check(id)) open = true;
    } catch {
      const first = this.errors.get("") ?? now;
      this.errors.set("", first);
      if (now - first < this.duration) open = true;
    }
    if (open) {
      this.idleSince = undefined;
      return false;
    }
    this.idleSince ??= now;
    return now - this.idleSince >= this.duration;
  }

  pageConnected(): void {
    this.idleSince = undefined;
  }
}
