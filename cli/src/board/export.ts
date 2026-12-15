import { randomBytes } from "node:crypto";
import { rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { retryTransient } from "../run/store.js";
import { BoardState, type TrackerSource } from "./server.js";
import { BOARD_STRINGS } from "./strings.js";
import type {
  BoardSnapshot,
  BoardStart,
  ReplayLog,
  RunDetail,
  SpecDetail,
} from "./types.js";

/**
 * Reads the board once, as the live server would, with every run's detail and event log and
 * every spec's detail, for a page that needs no server.
 */
export async function collectBoardSnapshot(options: {
  root: string;
  tracker: TrackerSource | null;
  start?: BoardStart;
  onWarning?: (message: string) => void;
}): Promise<BoardSnapshot> {
  const warn = options.onWarning ?? (() => {});
  const state = new BoardState(options.root, warn);
  await state.poll();
  if (options.tracker) {
    state.setTracker(await options.tracker.poll());
    // No GitHub remote is not a failure: the live board shows no specs either.
    const tracker = state.overview?.tracker.state;
    if (tracker && tracker !== "ok" && tracker !== "not-github") {
      warn(
        `GitHub specs not included: ${BOARD_STRINGS.en[`tracker.${tracker}`]}.`,
      );
    }
  } else {
    // Without a tracker the page shows no specs rather than waiting for them.
    state.setTracker({
      status: { state: "not-github", repo: null, synced_at: null, error: null },
      specs: [],
      loose: [],
      issues: [],
      details: new Map(),
    });
  }
  const overview = state.overview;
  if (!overview) throw new Error("The board could not be read.");
  const runs: Record<string, RunDetail> = {};
  const replays: Record<string, ReplayLog> = {};
  for (const { id } of overview.runs) {
    const detail = state.detail(id);
    const replay = state.replayLog(id);
    if (detail) runs[id] = detail;
    if (replay) replays[id] = replay;
  }
  const specs: Record<number, SpecDetail> = {};
  for (const { number } of overview.specs) {
    const detail = state.spec(number);
    if (detail) specs[number] = detail;
  }
  return {
    overview,
    runs,
    specs,
    replays,
    ...(options.start === undefined ? {} : { start: options.start }),
  };
}

/** Writes the file through a temporary file beside it, so a reader never sees half a page. */
export async function writeBoardExport(
  path: string,
  html: string,
): Promise<void> {
  const temporary = join(
    dirname(path),
    `.${basename(path)}.${randomBytes(6).toString("hex")}.tmp`,
  );
  try {
    await writeFile(temporary, html, { flag: "wx" });
    await retryTransient(() => rename(temporary, path));
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}
