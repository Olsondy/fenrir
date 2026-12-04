import type { RunEvent, TaskStatus } from "../events/schema.js";
import { reduceTasks } from "../events/tasks.js";
import {
  type ActivityEntry,
  type AgentLane,
  type Decision,
  laneActivityLimit,
  type PhaseEntry,
  type RunDetail,
  type RunSnapshot,
  type RunStatus,
  type RunSummary,
  type TaskCounts,
} from "./types.js";

const taskOrder: TaskStatus[] = [
  "waiting-user",
  "running",
  "rework",
  "checking",
  "failed",
  "ready",
  "planned",
  "done",
  "dropped",
];
const runOrder: RunStatus[] = [
  "waiting-user",
  "active",
  "failed",
  "idle",
  "done",
];
const active = (lane: AgentLane) =>
  lane.status === "starting" || lane.status === "running";
const newest = (values: string[]): string | null =>
  values.sort().at(-1) ?? null;

function relativeText(text: string, worktree: string | undefined): string {
  if (!worktree) return text;
  const windows =
    /^[a-z]:[\\/]|^\\\\/i.test(worktree) || worktree.includes("\\");
  const normalized = worktree.replace(/\\/g, "/").replace(/\/$/, "");
  const index = (windows ? normalized.toLowerCase() : normalized).indexOf(
    "/.worktree/",
  );
  const roots =
    index === -1 ? [normalized] : [normalized, normalized.slice(0, index)];
  return roots.reduce((value, root) => {
    const escaped = root
      .split("/")
      .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join("[\\\\/]");
    return value.replace(
      new RegExp(`${escaped}[\\\\/]`, windows ? "gi" : "g"),
      "",
    );
  }, text);
}

function eventLanes(
  events: readonly RunEvent[],
  snapshot: RunSnapshot,
): AgentLane[] {
  const lanes = new Map<string, AgentLane>();
  const items = new Map<string, Map<string, ActivityEntry>>();
  for (const event of events) {
    if (!("agent" in event)) continue;
    const key = `${event.agent}#${event.attempt}`;
    if (event.type === "agent.dispatched") {
      if (!lanes.has(key)) {
        lanes.set(key, {
          key,
          agent: event.agent,
          attempt: event.attempt,
          role: event.role,
          kind: event.kind,
          branch: event.branch,
          task: event.task,
          resumed: event.resumed,
          status: "starting",
          session_id: null,
          exit_code: null,
          recovered: false,
          dispatched_at: event.at,
          started_at: null,
          ended_at: null,
          activities: [],
          activity_total: 0,
          from_run_json: false,
        });
        items.set(key, new Map());
      }
      continue;
    }
    const lane = lanes.get(key);
    if (!lane) continue;
    switch (event.type) {
      case "agent.started":
        lane.status = "running";
        lane.started_at = event.at;
        break;
      case "agent.session":
        lane.session_id = event.session_id;
        break;
      case "agent.exited":
        lane.status = event.status;
        lane.exit_code = event.exit_code;
        lane.recovered = event.recovered;
        lane.ended_at = event.at;
        break;
      case "agent.activity": {
        const worktree = snapshot.run?.agents.find(
          (agent) => agent.name === event.agent,
        )?.worktree;
        const entry =
          event.item === undefined
            ? undefined
            : items.get(key)?.get(event.item);
        if (entry) {
          entry.summary = relativeText(event.summary, worktree);
          if (event.detail !== undefined) {
            entry.detail = relativeText(event.detail, worktree);
          }
          if (event.state !== undefined) entry.state = event.state;
          entry.updated_at = event.at;
        } else {
          const added: ActivityEntry = {
            at: event.at,
            updated_at: event.at,
            kind: event.kind,
            summary: relativeText(event.summary, worktree),
            detail:
              event.detail === undefined
                ? null
                : relativeText(event.detail, worktree),
            state: event.state ?? null,
            item: event.item ?? null,
          };
          lane.activities.push(added);
          if (event.item !== undefined) items.get(key)?.set(event.item, added);
        }
        break;
      }
    }
  }
  return [...lanes.values()];
}

function fallback(
  lanes: AgentLane[],
  snapshot: RunSnapshot,
  warnings: string[],
): void {
  for (const agent of snapshot.run?.agents ?? []) {
    const attempt = agent.attempt ?? 1;
    const key = `${agent.name}#${attempt}`;
    if (snapshot.events.length === 0) {
      lanes.push({
        key,
        agent: agent.name,
        attempt,
        role: agent.role,
        kind: agent.kind,
        branch: null,
        task: agent.task ?? null,
        resumed: attempt > 1,
        status: agent.status,
        session_id: agent.session_id,
        exit_code: agent.exit_code,
        recovered: false,
        dispatched_at: agent.started_at,
        started_at: agent.started_at,
        ended_at: agent.ended_at,
        activities: [],
        activity_total: 0,
        from_run_json: true,
      });
    } else {
      const lane = lanes.find((entry) => entry.key === key);
      if (
        lane &&
        lane.ended_at === null &&
        agent.status !== "running" &&
        agent.ended_at
      ) {
        lane.status = agent.status;
        lane.exit_code = agent.exit_code;
        lane.ended_at = agent.ended_at;
        warnings.push(
          `${agent.name} finished without an exit event; status from run.json`,
        );
      }
    }
  }
}

function countTasks(tasks: RunDetail["tasks"]): TaskCounts {
  const counts: TaskCounts = {
    total: 0,
    done: 0,
    open: 0,
    waiting_user: 0,
    running: 0,
    checking: 0,
    rework: 0,
    failed: 0,
    ready: 0,
    planned: 0,
    dropped: 0,
  };
  for (const task of tasks) {
    counts[task.status === "waiting-user" ? "waiting_user" : task.status]++;
    if (task.status !== "dropped") counts.total++;
  }
  counts.open = counts.total - counts.done;
  return counts;
}

export function buildRunDetail(
  snapshot: RunSnapshot,
  options?: { until?: number },
): RunDetail {
  const limited = options?.until !== undefined;
  const events = limited
    ? snapshot.events.slice(
        0,
        Math.max(0, Math.min(snapshot.events.length, options?.until ?? 0)),
      )
    : snapshot.events;
  const warnings: string[] = [];
  if (snapshot.malformed_lines > 0) {
    warnings.push(
      `${snapshot.malformed_lines} lines in events.jsonl could not be read and were skipped`,
    );
  }
  if (snapshot.run_error) {
    warnings.push(`run.json could not be read: ${snapshot.run_error}`);
  }
  const lanes = eventLanes(events, snapshot);
  if (!limited) fallback(lanes, snapshot, warnings);
  const tasks = reduceTasks(events)
    .map((task) => {
      const taskLanes = lanes.filter((lane) => lane.task === task.id);
      const refs = [
        ...new Set(
          events.flatMap((event) =>
            event.type === "task.status" &&
            event.task === task.id &&
            event.ref !== undefined
              ? [event.ref]
              : [],
          ),
        ),
      ];
      return {
        id: task.id,
        title: task.title,
        owner: task.owner,
        after: task.after,
        status: task.status,
        note: task.note,
        attempts: task.attempts,
        updated_at: task.updated_at,
        refs,
        lanes: taskLanes.map((lane) => lane.key),
        current_lane:
          taskLanes.find(active)?.key ?? taskLanes.at(-1)?.key ?? null,
        last_activity_at:
          newest(
            taskLanes.flatMap((lane) =>
              lane.activities.map((entry) => entry.updated_at),
            ),
          ) ?? task.updated_at,
      };
    })
    .sort((a, b) => taskOrder.indexOf(a.status) - taskOrder.indexOf(b.status));
  for (const lane of lanes) {
    lane.activity_total = lane.activities.length;
    lane.activities = lane.activities.slice(-laneActivityLimit);
  }
  const phases: PhaseEntry[] = [];
  const decisions: Decision[] = [];
  for (const event of events) {
    if (event.type === "phase.marked") {
      phases.push({
        phase: event.phase,
        at: event.at,
        note: event.note ?? null,
      });
    }
    if (
      (event.type === "phase.marked" || event.type === "task.status") &&
      event.note !== undefined
    ) {
      decisions.push({
        at: event.at,
        ref: event.type === "phase.marked" ? event.phase : event.task,
        note: event.note,
      });
    }
  }
  const counts = countTasks(tasks);
  const activeAgents = lanes.filter(active).length;
  const status: RunStatus =
    counts.waiting_user > 0
      ? "waiting-user"
      : activeAgents > 0 || counts.running > 0
        ? "active"
        : counts.failed > 0
          ? "failed"
          : (counts.total > 0 && counts.done === counts.total) ||
              (tasks.length === 0 && lanes.length > 0 && activeAgents === 0)
            ? "done"
            : "idle";
  const agentTimes =
    snapshot.run?.agents.flatMap((agent) => [
      agent.started_at,
      ...(agent.ended_at ? [agent.ended_at] : []),
    ]) ?? [];
  return {
    summary: {
      id: snapshot.id,
      status,
      phase: phases.at(-1)?.phase ?? null,
      counts,
      active_agents: activeAgents,
      lanes: lanes.length,
      waiting: tasks
        .filter((task) => task.status === "waiting-user")
        .map(({ id, title }) => ({ id, title })),
      // A replay shows the run as of its events; run.json reflects later times.
      updated_at:
        newest(events.map((event) => event.at)) ??
        (limited ? null : newest(agentTimes)),
      warnings,
    },
    phases,
    tasks,
    lanes,
    files: snapshot.files,
    decisions: decisions.reverse().slice(0, 3),
    event_count: snapshot.events.length,
    as_of: limited ? (events.at(-1)?.at ?? null) : null,
  };
}

export function sortRunSummaries(runs: readonly RunSummary[]): RunSummary[] {
  return [...runs].sort(
    (a, b) =>
      runOrder.indexOf(a.status) - runOrder.indexOf(b.status) ||
      (a.updated_at === b.updated_at
        ? 0
        : a.updated_at === null
          ? 1
          : b.updated_at === null
            ? -1
            : b.updated_at.localeCompare(a.updated_at)) ||
      a.id.localeCompare(b.id),
  );
}
