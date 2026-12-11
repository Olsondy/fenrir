import { buildRunDetail } from "../../src/board/model.js";
import type { ReplayLog, RunDetail } from "../../src/board/types.js";

/** Loads a run as it stood after its first `until` events. */
export type LoadFrame = (until: number) => Promise<RunDetail>;

/** A replay frame computed from a static export's event log, the same way the server does. */
export function snapshotFrame(log: ReplayLog, until: number): RunDetail {
  return buildRunDetail(log, { until });
}

/** Replay frames for one run: from the embedded log in a static export, else from the board server. */
export function frameLoader(
  runId: string,
  replays: Record<string, ReplayLog> | null,
): LoadFrame {
  if (replays) {
    const log = Object.hasOwn(replays, runId) ? replays[runId] : undefined;
    return (until) =>
      log
        ? Promise.resolve(snapshotFrame(log, until))
        : Promise.reject(new Error("This export has no replay for the run."));
  }
  return async (until) => {
    const r = await fetch(
      `/api/runs/${encodeURIComponent(runId)}?until=${until}`,
    );
    if (!r.ok) throw new Error("Replay request failed");
    return (await r.json()) as RunDetail;
  };
}
