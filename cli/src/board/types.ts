import type { ActivityKind } from "../adapters/index.js";
import type { AgentKind, SettingsChange } from "../config/index.js";
import type {
  Phase,
  RunEvent,
  RunLevel,
  TaskStatus,
  TaskVerdict,
  TokenUsage,
} from "../events/schema.js";
import type { TaskAttempt } from "../events/tasks.js";
import type { RunUsage } from "../events/usage.js";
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
  /** The first heading of the run's `requirement.md`; null without one. */
  requirement_title: string | null;
  /** The managed host should be at work, but its supervisor is gone. */
  host_interrupted: boolean;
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
  home: string | null;
  new_session: "provider" | "home" | "requested" | null;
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
  /** The model the stream named, else the configured one; null means the vendor default. */
  model: string | null;
  /** The effort recorded for this attempt; null when none was recorded. */
  effort: string | null;
  /** Where `model` came from. */
  model_source: "agent" | "config" | null;
  /** The attempt's latest cumulative usage; null until the vendor reports any. */
  usage: TokenUsage | null;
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
  /** GitHub facts when the task is a ticket; null or absent for run tasks. */
  ticket?: TicketInfo | null;
  /** Newest activity of the task's lanes, else its own last update. */
  last_activity_at: string;
  updated_at: string;
  /** Latest `--verdict` of the task; reset by a new dispatch. */
  verdict: TaskVerdict | null;
  /** Time of the event that set `verdict`; null when `verdict` is null. */
  verdict_at: string | null;
  /** `--by` of the task's latest rework that named one. */
  sent_back_by: string | null;
  /** Time of `task.added`. */
  created_at: string;
  /** 0-based registration order within the run; stable for layout. */
  order: number;
}

/** A send-back recorded with `task set <to> rework --by <from>`. */
export interface ReworkRecord {
  /** 1-based position of the event in `events.jsonl`. */
  index: number;
  at: string;
  /** The task whose check sent the work back. */
  from: string;
  /** The task sent back. */
  to: string;
  note: string | null;
}

/** One workflow-level event, for stepping through a replay. */
export interface FlowStep {
  /** 1-based position in `events.jsonl`; pass it as `?until=`. */
  index: number;
  at: string;
  type:
    | "task.added"
    | "task.status"
    | "agent.dispatched"
    | "agent.exited"
    | "phase.marked";
  /** Task of the event; for `agent.exited`, resolved from its dispatch. */
  task?: string;
  /** `task.added` only. */
  title?: string;
  /** `task.added` only. */
  owner?: string;
  /** `task.status`: the task status; `agent.exited`: the exit status. */
  status?: TaskStatus | "succeeded" | "failed";
  verdict?: TaskVerdict;
  by?: string;
  /** `agent.dispatched`, and `agent.exited` resolved from its dispatch. */
  kind?: AgentKind;
  /** `agent.dispatched` only. */
  resumed?: boolean;
  /** `phase.marked` only. */
  phase?: Phase;
  note?: string;
}

/** One handover: host to agent, agent to host, host to user, or user to host. */
export interface TalkMessage {
  type: "message";
  /** 1-based position of the event in `events.jsonl`. */
  index: number;
  at: string;
  /** `host`, `user` or a role. */
  from: string;
  to: string;
  task: string | null;
  /** With `attempt`: whose whole text `/message` serves; null for host and user notes. */
  agent: string | null;
  attempt: number | null;
  /** The CLI behind the agent; null for host and user notes. */
  kind: AgentKind | null;
  /** The start of the text; null when none was recorded. */
  text: string | null;
  /** `text` is the whole message. */
  complete: boolean;
  /** Replies: time since the dispatch. */
  took_ms: number | null;
  /** `waiting-user` until the user answers; `done` for an answer without a note. */
  status: "failed" | "waiting-user" | "done" | null;
}

export type TalkItem =
  | TalkMessage
  | { type: "phase"; index: number; at: string; phase: Phase }
  | {
      /** The host's judgment of a task. */
      type: "judgment";
      index: number;
      at: string;
      task: string;
      /** The task's owner. */
      who: string;
      status: TaskStatus;
      verdict: TaskVerdict | null;
      text: string | null;
    };

/** One whole message, read from the run's `messages/`. */
export interface MessageText {
  /** The role instructions sent before the prompt; empty for a reply. */
  role: string;
  text: string;
  /** What `--attach-diff` appended; empty without it and for a reply. */
  attached: string;
  /** The file is longer than the board reads. */
  truncated: boolean;
}

export interface Decision {
  at: string;
  /** Task id or phase name the note belongs to. */
  ref: string;
  note: string;
}

/** The run's managed host as its events tell it; runs whose host is the user's session have none. */
export interface ManagedHost {
  /**
   * Until the first phase, task or agent, a host at work is `preparing`, and one whose supervisor
   * is gone is `interrupted`.
   */
  state:
    | "preparing"
    | "working"
    | "waiting"
    | "blocked"
    | "interrupted"
    | "closed"
    | "stopped";
  /** Why it is blocked, or was stopped. */
  note: string | null;
  turns: number;
  model: string | null;
  effort: string | null;
  /** The context as the last turn left it. */
  context_used: number | null;
  /** Tokens and cost added over all turns. */
  usage: RunUsage | null;
}

export interface RunSummary {
  id: string;
  level: RunLevel | null;
  status: RunStatus;
  phase: Phase | null;
  counts: TaskCounts;
  active_agents: number;
  lanes: number;
  waiting: { id: string; title: string }[];
  /** Null without a managed host. */
  host: ManagedHost | null;
  /** Time of the newest event, else the newest `run.json` agent time, else null. */
  updated_at: string | null;
  warnings: BoardMessage[];
  /** Tokens and cost added over all lanes; null when no lane reported usage. */
  usage: RunUsage | null;
  /** The requirement title the host recorded (`mark --title`); null without one. */
  title: string | null;
  /** The first heading of the requirement, until the host records a title. */
  requirement_title: string | null;
  /** Issues the host recorded (`mark --issue`), ascending; empty without any. */
  issues: number[];
  /** Branches agents were dispatched on, in first-use order; used to find a PR. */
  branches: string[];
  /** Time of the first event, else the earliest run.json agent start. */
  started_at: string | null;
  /** The newest live lane, else the newest lane; null without lanes. */
  latest_lane: RunLaneSummary | null;
  sub_tickets: SubTicketSummary[];
}

/** A sub-ticket as the parent's card shows it. */
export interface SubTicketSummary {
  /** Task id in the run; for a spec, the task id in the spec's graph, `#<n>`. */
  id: string;
  /** Issue number; null without GitHub. */
  number: number | null;
  url: string | null;
  title: string;
  status: TaskStatus;
  /** Ids of the sub-tickets in the same list that it depends on. */
  after: string[];
  /** Its live or latest agent. */
  lane: RunLaneSummary | null;
}

/** A lane in a run summary, enough for a board card. */
export interface RunLaneSummary {
  role: string;
  kind: AgentKind;
  model: string | null;
  effort: string | null;
  model_source: "agent" | "config" | null;
  status: LaneStatus;
  started_at: string | null;
}

/** Text for the page as a code and its values; the page translates it. Never raw tool output. */
export interface BoardMessage {
  /** A key under `msg.` in strings.ts, for example `malformedLines`. */
  code: string;
  vars: Record<string, string | number>;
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
  /** Send-backs with a `by`, in event order; limited by `until`. */
  reworks: ReworkRecord[];
  /** Workflow-level events of the whole log, in order; not limited by `until`. */
  flow_steps: FlowStep[];
  /** What was handed over, in event order; limited by `until`. */
  talk: TalkItem[];
}

export interface BoardOverview {
  generated_at: string;
  project: string;
  current_run: string | null;
  runs: RunSummary[];
  tracker: TrackerStatus;
  /** Open specs first (waiting-user, active, then the rest), then closed ones. */
  specs: SpecSummary[];
  /** Open issues with neither a parent nor sub-issues, newest update first. */
  loose: LooseIssue[];
  /** Requirements by column, for the tracking board. */
  tracking: TrackingBoard;
  roles_config: BoardRoleConfig;
}

export interface BoardRoleEntry {
  /** The name of the directory the role's CLI runs with; null for the default. */
  home: string | null;
  name: string;
  kind: AgentKind;
  model: string | null;
  effort: string | null;
  efforts: string[];
  effort_locked_by_launch_args: boolean;
  /** `agents.<kind>.models` in config order. */
  candidates: string[];
  /** Vendor-listed models in CLI order, minus the candidates. */
  listed: string[];
  /** Models this project's runs used for this kind, newest first, minus candidates and listed. */
  used: string[];
  /** The role sets its model in launch_args, so the board does not change it. */
  locked_by_launch_args: boolean;
}
export interface BoardRoleConfig {
  status: "ok" | "missing" | "invalid";
  path: string | null;
  legacy: boolean;
  revision: string | null;
  roles: BoardRoleEntry[];
  host: BoardRoleEntry | null;
  /** The rest of the configuration; only on the live board, never in a static export. */
  settings: BoardSettings | null;
  error: string | null;
}
/** The configuration besides models, efforts and directories, with defaults filled in. */
export interface BoardSettings {
  /** What the board may change. `host.*` is absent without a `host` section. */
  values: SettingsChange;
  /** The settings and commands that the file does not set. */
  defaults: string[];
  host_launch_args: string[] | null;
  roles: {
    name: string;
    kind: AgentKind;
    /** A packet that comes with fenrir, or null for a project file. */
    packet: string | null;
    instructions: string | null;
    launch_args: string[];
    plan_partner: boolean;
    reviewer: boolean;
  }[];
  agents: { kind: AgentKind; command: string; models: string[] }[];
  skills: { name: string; source: string; fallback: string }[];
}

// ---------- tracking board ----------

/** A label as GitHub has it. */
export interface IssueLabel {
  name: string;
  /** Six hex digits; null for anything else. */
  color: string | null;
}

/** A root issue without sub-issues, open or closed in the last 30 days. */
export interface IssueRef {
  number: number;
  title: string;
  /** `https://github.com/...` only. */
  url: string;
  state: "open" | "closed";
  labels: IssueLabel[];
  updated_at: string;
  closed_at: string | null;
  /** Pull requests that close it, with their head branch (null when GitHub has none). */
  prs: {
    number: number;
    state: "open" | "merged" | "closed";
    head_ref: string | null;
  }[];
}

export type TrackingColumn =
  | "todo"
  | "plan"
  | "build"
  | "review"
  | "ship"
  | "done";

/** One card: a run (with all its issues), else a spec, else an issue. */
export interface TrackingCard {
  /** `run:<id>`, `spec:<n>` or `issue:<n>`. */
  key: string;
  column: TrackingColumn;
  /** The run's recorded title, else its first issue's, else the requirement's, else the run id. */
  title: string;
  waiting: boolean;
  waiting_items: { id: string; title: string }[];
  /** The labels of an issue or spec in todo; empty on every other card. */
  labels: IssueLabel[];
  /** Issues the card stands for; a title is null when the issue is not listed. */
  issues: {
    number: number;
    title: string | null;
    url: string | null;
    state: "open" | "closed" | null;
  }[];
  run: RunSummary | null;
  /** The spec this card stands for or belongs to; with a run the card opens the run. */
  spec: SpecSummary | null;
  sub_tickets: SubTicketSummary[];
  updated_at: string | null;
}

export interface TrackingBoard {
  counts: { todo: number; in_progress: number; waiting: number; done: number };
  /** Every card once; waiting cards first in each column, then newest update. */
  columns: Record<TrackingColumn, TrackingCard[]>;
}

// ---------- GitHub tickets ----------

export type TrackerState =
  | "loading"
  | "ok"
  | "not-github"
  | "gh-missing"
  | "gh-unauthenticated"
  | "error";

export interface TrackerStatus {
  state: TrackerState;
  /** `owner/name` from the git remote; null when there is none. */
  repo: string | null;
  /** Time of the last successful poll. */
  synced_at: string | null;
  /** With state `error`: what failed, for the page to translate. Kept data stays shown. */
  error: BoardMessage | null;
}

export interface SpecSummary {
  number: number;
  title: string;
  /** `https://github.com/...` only. */
  url: string;
  state: "open" | "closed";
  status: RunStatus;
  labels: IssueLabel[];
  /** Leaf tickets (no sub-issues): done counts done and dropped. */
  progress: { done: number; total: number };
  /** Over leaf tickets. */
  counts: TaskCounts;
  waiting: { id: string; title: string }[];
  updated_at: string;
  closed_at: string | null;
  /** Pull requests that close the spec's root issue, for matching a run by branch. */
  prs: IssueRef["prs"];
}

export interface LooseIssue {
  number: number;
  title: string;
  url: string;
  labels: string[];
  updated_at: string;
}

/** One `<!-- sop:<kind> key=value ... -->` comment marker, reduced to the fields shown. */
export interface TicketMarker {
  kind: string;
  at: string;
  agent: string | null;
  role: string | null;
  verdict: TaskVerdict | null;
  cycle: number | null;
  /** Short commit (7 characters). */
  commit: string | null;
  /** `stage=` of gate and notify markers. */
  stage: string | null;
}

/** GitHub facts of a task that is a ticket; null for run tasks. */
export interface TicketInfo {
  number: number;
  url: string;
  labels: string[];
  /** Labels not already shown as status or lane (triage, `sop:*`, `role:*` removed). */
  extra_labels: string[];
  assignees: string[];
  /** Task id of the parent issue when it is not the spec itself. */
  group: string | null;
  /** For a ticket with its own sub-issues. */
  children: { done: number; total: number } | null;
  /** Every blocker, inside the spec's tree or not. Blockers inside the tree also appear in `after`. */
  blocked_by: { id: string; open: boolean; inside: boolean }[];
  prs: { number: number; state: "open" | "merged" | "closed" }[];
  /** Highest `cycle=` in the markers; 0 without markers. */
  cycle: number;
  markers: TicketMarker[];
}

/**
 * A spec drawn like a run: every issue of its tree except the root is a task with `ticket` set and
 * `owner` set to its lane key. Run-only fields are empty.
 */
export interface SpecDetail extends RunDetail {
  spec: SpecSummary;
  lanes_by: "role" | "assignee" | "group";
  /** Display name per lane key (owner): a role, an assignee, or a group's `#n title`. Empty key: no role / unassigned / the spec's direct tickets. */
  lane_labels: Record<string, string>;
}

export const laneActivityLimit = 500;

// ---------- page snapshot ----------

/** A run's event log as embedded in a static export for offline replay: run.json dropped, worktree paths in activity text made relative. */
export type ReplayLog = Omit<RunSnapshot, "run"> & { run: null };

/** The page a static export opens on when its URL has no hash. */
export type BoardStart =
  | { kind: "run"; id: string }
  | { kind: "spec"; number: number };

/** The board's data embedded in the page instead of fetched from the server. */
export interface BoardSnapshot {
  overview: BoardOverview;
  runs: Record<string, RunDetail>;
  specs: Record<number, SpecDetail>;
  /** Present in a static export; keyed by run id. */
  replays?: Record<string, ReplayLog>;
  /** Present when the export was asked to open on a run or spec. */
  start?: BoardStart;
}
