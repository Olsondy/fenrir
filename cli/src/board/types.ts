import type { ActivityKind } from "../adapters/index.js";
import type { AgentKind } from "../config/index.js";
import type { Phase, RunEvent, TaskStatus } from "../events/schema.js";
import type { TaskAttempt } from "../events/tasks.js";
import type { RunRecord } from "../run/store.js";

/** What the reader returns for one run; the model turns it into a RunDetail. */
export interface RunSnapshot {
  id: string;
  /** Every complete, valid event line in file order. */
  events: RunEvent[];
  /** Complete lines that did not parse or failed the schema (a torn last line is not counted). */
  malformed_lines: number;
  /** `run.json`, or null when it is missing or unreadable. */
  run: RunRecord | null;
  /** Why `run.json` could not be read; null when it was read or is simply missing. */
  run_error: string | null;
  /** Host-written files of the run, project-relative with forward slashes. */
  files: string[];
  /** Project root name, for display. */
  project: string;
}

export type RunStatus = "waiting-user" | "active" | "failed" | "done" | "idle";

export interface TaskCounts {
  total: number;
  done: number;
  open: number;
  waiting_user: number;
  running: number;
  checking: number;
  rework: number;
  failed: number;
  ready: number;
  planned: number;
  dropped: number;
}

export interface PhaseEntry {
  phase: Phase;
  at: string;
  note: string | null;
}

export interface ActivityEntry {
  /** Time of the first event of this entry. */
  at: string;
  /** Time of the latest event folded into this entry. */
  updated_at: string;
  kind: ActivityKind;
  summary: string;
  detail: string | null;
  state: "started" | "completed" | "failed" | null;
  item: string | null;
}

export type LaneStatus = "starting" | "running" | "succeeded" | "failed";

export interface AgentLane {
  /** `${agent}#${attempt}` */
  key: string;
  agent: string;
  attempt: number;
  role: string;
  kind: AgentKind;
  branch: string | null;
  task: string | null;
  resumed: boolean;
  status: LaneStatus;
  session_id: string | null;
  exit_code: number | null;
  recovered: boolean;
  dispatched_at: string;
  started_at: string | null;
  ended_at: string | null;
  /** Newest entries last, at most `laneActivityLimit`. */
  activities: ActivityEntry[];
  /** Entries after folding, before the limit. */
  activity_total: number;
  /** Built from `run.json` alone (the run has no event log for it). */
  from_run_json: boolean;
}

export interface BoardTask {
  id: string;
  title: string;
  owner: string;
  after: string[];
  status: TaskStatus;
  note: string | null;
  /** Every `--ref` recorded for the task, oldest first, without duplicates. */
  refs: string[];
  attempts: TaskAttempt[];
  /** Keys of the lanes that worked on the task, oldest first. */
  lanes: string[];
  /** The running lane, else the newest lane, else null. */
  current_lane: string | null;
  /** Newest activity of the task's lanes, else its own last update. */
  last_activity_at: string;
  updated_at: string;
}

export interface Decision {
  at: string;
  /** Task id or phase name the note belongs to. */
  ref: string;
  note: string;
}

export interface RunSummary {
  id: string;
  status: RunStatus;
  phase: Phase | null;
  counts: TaskCounts;
  active_agents: number;
  lanes: number;
  waiting: { id: string; title: string }[];
  /** Time of the newest event, else the newest `run.json` agent time, else null. */
  updated_at: string | null;
  warnings: string[];
}

export interface RunDetail {
  summary: RunSummary;
  phases: PhaseEntry[];
  /** Open work first: waiting-user, running, rework, checking, failed, ready, planned, done, dropped. */
  tasks: BoardTask[];
  /** In dispatch order. */
  lanes: AgentLane[];
  files: string[];
  /** Newest first, at most three: notes from `task set --note` and `mark --note`. */
  decisions: Decision[];
  /** Events in the run's log (all of them, also when `until` limits the view). */
  event_count: number;
  /** With `until`: time of the last included event; otherwise null. */
  as_of: string | null;
}

export interface BoardOverview {
  generated_at: string;
  project: string;
  current_run: string | null;
  runs: RunSummary[];
}

export const laneActivityLimit = 500;
