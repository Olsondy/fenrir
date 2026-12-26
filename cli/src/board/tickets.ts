import type { TaskStatus } from "../events/schema.js";
import { countTasks, taskOrder } from "./model.js";
import type {
  BoardTask,
  IssueLabel,
  IssueRef,
  LooseIssue,
  RunStatus,
  SpecDetail,
  SpecSummary,
  TicketMarker,
} from "./types.js";

export interface RawIssue {
  number: number;
  title: string;
  state: "OPEN" | "CLOSED";
  stateReason: "COMPLETED" | "NOT_PLANNED" | "DUPLICATE" | null;
  url: string;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  labels: string[];
  /** GitHub's color by label name. */
  labelColors?: ReadonlyMap<string, string>;
  assignees: string[];
  blockedBy: { number: number; state: "OPEN" | "CLOSED"; url: string }[];
  prs: {
    number: number;
    state: "OPEN" | "MERGED" | "CLOSED";
    headRefName?: string | null;
  }[];
  subIssuesSummary: { total: number; completed: number };
  subIssues: RawIssue[];
}

const markerKinds = new Set([
  "dispatch",
  "report",
  "review",
  "gate",
  "merge",
  "notify",
  "consolidated",
]);
const triageLabels = new Set([
  "ready-for-agent",
  "ready-for-human",
  "needs-info",
]);
const githubUrl = (url: string): string =>
  url.startsWith("https://github.com/") ? url : "";

function repositoryOf(url: string): string | null {
  return /^https:\/\/github\.com\/([^/]+\/[^/]+)\//.exec(url)?.[1] ?? null;
}

/** `#N` in the spec's repository; `owner/name#N` for an issue from another one. */
function issueId(
  issue: { number: number; url: string },
  home: string | null,
): string {
  const repository = repositoryOf(issue.url);
  return repository && repository !== home
    ? `${repository}#${issue.number}`
    : `#${issue.number}`;
}

export function parseMarker(body: string, at: string): TicketMarker | null {
  const firstLine = body.split(/\r?\n/, 1)[0] ?? "";
  const match = /^<!-- sop:([a-z]+)(?:\s+([^\r\n]*?))?\s*-->/.exec(firstLine);
  if (!match) return null;
  const kind = match[1];
  if (!kind || !markerKinds.has(kind)) return null;
  const fields = new Map<string, string>();
  for (const entry of (match[2] ?? "").matchAll(/(?:^|\s)(\w+)=([^\s]+)/g)) {
    if (entry[1] && entry[2]) fields.set(entry[1], entry[2]);
  }
  const verdict = fields.get("verdict");
  const cycle = fields.get("cycle");
  const cycleNumber = cycle && /^\d+$/.test(cycle) ? Number(cycle) : null;
  return {
    kind,
    at,
    agent: fields.get("agent") ?? null,
    role: fields.get("role") ?? null,
    verdict:
      verdict === "passed" || verdict === "needs_changes" ? verdict : null,
    cycle:
      cycleNumber !== null && Number.isSafeInteger(cycleNumber)
        ? cycleNumber
        : null,
    commit: fields.get("commit")?.slice(0, 7) ?? null,
    stage: fields.get("stage") ?? null,
  };
}

export function ticketStatus(issue: RawIssue): TaskStatus {
  if (issue.state === "CLOSED") {
    return issue.stateReason === "NOT_PLANNED" ||
      issue.stateReason === "DUPLICATE"
      ? "dropped"
      : "done";
  }
  if (
    issue.labels.includes("ready-for-human") ||
    issue.labels.includes("needs-info")
  ) {
    return "waiting-user";
  }
  const stages: readonly [string, TaskStatus][] = [
    ["sop:design", "running"],
    ["sop:build", "running"],
    ["sop:review", "running"],
    ["sop:design-gate", "checking"],
    ["sop:accept", "waiting-user"],
    ["sop:rework", "rework"],
  ];
  for (const [label, status] of stages) {
    if (issue.labels.includes(label)) return status;
  }
  if (issue.blockedBy.some((blocker) => blocker.state === "OPEN")) {
    return "planned";
  }
  if (issue.prs.some((pr) => pr.state === "OPEN")) return "running";
  return "ready";
}

interface TreeEntry {
  issue: RawIssue;
  parent: RawIssue;
}

function walk(root: RawIssue): TreeEntry[] {
  return [...root.subIssues]
    .sort((a, b) => a.number - b.number)
    .flatMap((issue) => [{ issue, parent: root }, ...walk(issue)]);
}

function specStatus(root: RawIssue, tasks: BoardTask[]): RunStatus {
  if (root.state === "CLOSED") return "done";
  if (tasks.some((task) => task.status === "waiting-user")) {
    return "waiting-user";
  }
  if (
    tasks.some((task) =>
      ["running", "checking", "rework"].includes(task.status),
    )
  ) {
    return "active";
  }
  return tasks.some((task) => task.status === "failed") ? "failed" : "idle";
}

export function buildSpecDetail(
  root: RawIssue,
  /** Keyed by issue URL: sub-issues may live in other repositories. */
  markers: ReadonlyMap<string, readonly TicketMarker[]>,
): SpecDetail {
  const entries = walk(root);
  const home = repositoryOf(root.url);
  const inside = new Set([root.url, ...entries.map(({ issue }) => issue.url)]);
  const hasRoles = entries.some(({ issue }) =>
    issue.labels.some((label) => label.startsWith("role:")),
  );
  // Lanes by assignee only when the tickets would land in two or more people's
  // lanes: the spec itself is not drawn, and a ticket's lane is its first assignee.
  const people = new Set(
    entries.flatMap(({ issue }) => issue.assignees.slice(0, 1)),
  );
  const lanesBy = hasRoles ? "role" : people.size >= 2 ? "assignee" : "group";
  const laneLabels: Record<string, string> = { "": "" };
  const tasks = entries.map(({ issue, parent }, order): BoardTask => {
    const history = [...(markers.get(issue.url) ?? [])].sort((a, b) =>
      a.at.localeCompare(b.at),
    );
    const review = history.filter((marker) => marker.kind === "review").at(-1);
    const group = parent === root ? null : issueId(parent, home);
    const roleLabel = issue.labels.find((label) => label.startsWith("role:"));
    const owner =
      lanesBy === "role"
        ? (roleLabel?.slice(5) ?? "")
        : lanesBy === "assignee"
          ? (issue.assignees[0] ?? "")
          : (group ?? "");
    if (owner) {
      // Define arbitrary GitHub label/login keys without invoking __proto__ setters.
      Object.defineProperty(laneLabels, owner, {
        value: lanesBy === "group" ? `${owner} ${parent.title}` : owner,
        enumerable: true,
        configurable: true,
        writable: true,
      });
    }
    return {
      id: issueId(issue, home),
      title: issue.title,
      owner,
      after: issue.blockedBy
        .filter((blocker) => inside.has(blocker.url))
        .map((blocker) => issueId(blocker, home)),
      status: ticketStatus(issue),
      note: null,
      refs: [],
      attempts: [],
      lanes: [],
      current_lane: null,
      updated_at: issue.updatedAt,
      last_activity_at: issue.updatedAt,
      created_at: issue.createdAt,
      order,
      verdict: review?.verdict ?? null,
      verdict_at: review?.at ?? null,
      sent_back_by: null,
      ticket: {
        number: issue.number,
        url: githubUrl(issue.url),
        labels: [...issue.labels],
        extra_labels: issue.labels.filter(
          (label) =>
            !triageLabels.has(label) &&
            !label.startsWith("sop:") &&
            !label.startsWith("role:"),
        ),
        assignees: [...issue.assignees],
        group,
        children:
          issue.subIssuesSummary.total > 0
            ? {
                done: issue.subIssuesSummary.completed,
                total: issue.subIssuesSummary.total,
              }
            : null,
        blocked_by: issue.blockedBy.map((blocker) => ({
          id: issueId(blocker, home),
          open: blocker.state === "OPEN",
          inside: inside.has(blocker.url),
        })),
        prs: issue.prs.map((pr) => ({
          number: pr.number,
          state:
            pr.state === "OPEN"
              ? "open"
              : pr.state === "MERGED"
                ? "merged"
                : "closed",
        })),
        cycle: Math.max(0, ...history.map((marker) => marker.cycle ?? 0)),
        markers: history,
      },
    };
  });
  const leaves = tasks.filter(
    (_, index) => entries[index]?.issue.subIssuesSummary.total === 0,
  );
  // Counts are per status (as for runs); progress counts a dropped leaf as finished.
  const counts = countTasks(leaves);
  const progress = {
    done: counts.done + counts.dropped,
    total: leaves.length,
  };
  // Anything waiting for the user, a group issue included, is listed.
  const waiting = tasks
    .filter((task) => task.status === "waiting-user")
    .map(({ id, title }) => ({ id, title }));
  const spec: SpecSummary = {
    number: root.number,
    title: root.title,
    url: githubUrl(root.url),
    state: root.state === "OPEN" ? "open" : "closed",
    status: specStatus(root, tasks),
    labels: issueLabels(root),
    progress,
    counts,
    waiting,
    updated_at:
      [root.updatedAt, ...entries.map(({ issue }) => issue.updatedAt)]
        .sort()
        .at(-1) ?? root.updatedAt,
    closed_at: root.closedAt,
    prs: prRefs(root),
  };
  return {
    spec,
    summary: {
      id: `spec:${root.number}`,
      level: null,
      status: spec.status,
      counts,
      waiting,
      updated_at: spec.updated_at,
      phase: null,
      host: null,
      active_agents: 0,
      lanes: 0,
      warnings: [],
      usage: null,
      title: null,
      requirement_title: null,
      issues: [],
      branches: [],
      started_at: null,
      latest_lane: null,
      sub_tickets: [],
    },
    tasks: [...tasks].sort(
      (a, b) =>
        taskOrder.indexOf(a.status) - taskOrder.indexOf(b.status) ||
        (a.ticket?.number ?? 0) - (b.ticket?.number ?? 0) ||
        a.id.localeCompare(b.id),
    ),
    lanes_by: lanesBy,
    lane_labels: laneLabels,
    phases: [],
    lanes: [],
    files: [],
    decisions: [],
    reworks: [],
    flow_steps: [],
    talk: [],
    event_count: 0,
    as_of: null,
  };
}

/** The labels with their colors. A color goes into a style, so anything but six hex digits is dropped. */
export function issueLabels(issue: RawIssue): IssueLabel[] {
  return issue.labels.map((name) => {
    const color = issue.labelColors?.get(name) ?? "";
    return { name, color: /^[0-9a-f]{6}$/i.test(color) ? color : null };
  });
}

/** The pull requests that close an issue, with their head branch, as the board shows them. */
export function prRefs(issue: RawIssue): IssueRef["prs"] {
  return issue.prs.map((pr) => ({
    number: pr.number,
    state:
      pr.state === "OPEN"
        ? "open"
        : pr.state === "MERGED"
          ? "merged"
          : "closed",
    head_ref: pr.headRefName ?? null,
  }));
}

export function toLooseIssue(issue: RawIssue): LooseIssue {
  return {
    number: issue.number,
    title: issue.title,
    url: githubUrl(issue.url),
    labels: [...issue.labels],
    updated_at: issue.updatedAt,
  };
}

export function sortSpecs(specs: readonly SpecSummary[]): SpecSummary[] {
  const statuses: RunStatus[] = [
    "waiting-user",
    "active",
    "failed",
    "idle",
    "done",
  ];
  return [...specs].sort((a, b) => {
    if (a.state !== b.state) return a.state === "open" ? -1 : 1;
    if (a.state === "closed") {
      return (
        (b.closed_at ?? "").localeCompare(a.closed_at ?? "") ||
        a.number - b.number
      );
    }
    return (
      statuses.indexOf(a.status) - statuses.indexOf(b.status) ||
      b.updated_at.localeCompare(a.updated_at) ||
      a.number - b.number
    );
  });
}
