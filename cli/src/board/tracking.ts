import type {
  IssueRef,
  RunSummary,
  SpecSummary,
  TrackingBoard,
} from "./types.js";

export interface TrackingInput {
  runs: readonly RunSummary[];
  specs: readonly SpecSummary[];
  /** Root issues without sub-issues, open or closed in the last 30 days. */
  issues: readonly IssueRef[];
}

/** Requirements by column for the tracking board. Pure: the same input gives the same board. */
export function buildTrackingBoard(_input: TrackingInput): TrackingBoard {
  // Implemented by task card 1B.
  return {
    counts: { todo: 0, in_progress: 0, waiting: 0, done: 0 },
    columns: { todo: [], plan: [], build: [], review: [], ship: [], done: [] },
  };
}
