// The board UI bundles this module too (static export replay), so it must stay free of
// Node and zod runtime imports: type-only imports from Node-side modules are fine.
import { runLevel } from "../events/level.js";
import type { RunEvent, TaskStatus } from "../events/schema.js";
import { reduceTasks } from "../events/tasks.js";
import { hostUsage, sumUsage } from "../events/usage.js";
import { agentWorktree, relativeText } from "./relative.js";
import { buildTalk } from "./talk.js";
import {
  type ActivityEntry,
  type AgentLane,
  type BoardMessage,
  type Decision,
  type FlowStep,
  laneActivityLimit,
  type ManagedHost,
  type PhaseEntry,
  type ReplayLog,
  type ReworkRecord,
  type RunDetail,
  type RunLaneSummary,
  type RunSnapshot,
  type RunStatus,
  type RunSummary,
  type TaskCounts,
} from "./types.js";

export const taskOrder: TaskStatus[] = [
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

/** The excerpt with relative paths; a complete one keeps its length equal to `chars`. */
function relativeHandover<T extends { excerpt: string; chars: number }>(
  text: T,
  worktree: string | undefined,
): T {
  const excerpt = relativeText(text.excerpt, worktree);
  return {
    ...text,
    excerpt,
    chars: text.chars - text.excerpt.length + excerpt.length,
  };
}

/**
 * The event log of a run for offline replay. buildRunDetail(replayLog(s), { until }) deep-equals
 * buildRunDetail(s, { until }) for every until.
 */
export function replayLog(snapshot: RunSnapshot): ReplayLog {
  const events = snapshot.events.map((event): RunEvent => {
    if (!("agent" in event)) return event;
    const worktree = agentWorktree(snapshot, event.agent);
    if (event.type === "agent.dispatched" && event.sent)
      return { ...event, sent: relativeHandover(event.sent, worktree) };
    if (event.type === "agent.exited" && event.reply)
      return { ...event, reply: relativeHandover(event.reply, worktree) };
    if (event.type !== "agent.activity") return event;
    return {
      ...event,
      summary: relativeText(event.summary, worktree),
      ...(event.detail === undefined
        ? {}
        : { detail: relativeText(event.detail, worktree) }),
    };
  });
  return { ...snapshot, events, run: null };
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
          home: event.home ?? null,
          new_session: event.new_session ?? null,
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
          model: event.model ?? null,
          effort: event.effort ?? null,
          model_source: event.model === undefined ? null : "config",
          usage: null,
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
      case "agent.model":
        lane.model = event.model;
        lane.model_source = "agent";
        break;
      case "agent.usage":
        lane.usage = event.usage;
        break;
      case "agent.exited":
        lane.status = event.status;
        lane.exit_code = event.exit_code;
        lane.recovered = event.recovered;
        lane.ended_at = event.at;
        break;
      case "agent.activity": {
        const worktree = agentWorktree(snapshot, event.agent);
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
  warnings: BoardMessage[],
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
        home: agent.home ?? null,
        new_session: null,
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
        model: agent.model ?? null,
        effort: agent.effort ?? null,
        model_source: agent.model ? "config" : null,
        usage: null,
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
        warnings.push({
          code: "noExitEvent",
          vars: { agent: agent.name },
        });
      }
    }
  }
}

export function countTasks(tasks: RunDetail["tasks"]): TaskCounts {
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

function flowSteps(events: readonly RunEvent[]): FlowStep[] {
  const dispatches = new Map<
    string,
    Extract<RunEvent, { type: "agent.dispatched" }>
  >();
  const steps: FlowStep[] = [];
  for (const [position, event] of events.entries()) {
    const base = { index: position + 1, at: event.at };
    switch (event.type) {
      case "task.added":
        steps.push({
          ...base,
          type: event.type,
          task: event.task,
          title: event.title,
          owner: event.owner,
        });
        break;
      case "task.status":
        steps.push({
          ...base,
          type: event.type,
          task: event.task,
          status: event.status,
          ...(event.note === undefined ? {} : { note: event.note }),
          ...(event.verdict === undefined ? {} : { verdict: event.verdict }),
          ...(event.by === undefined ? {} : { by: event.by }),
        });
        break;
      case "agent.dispatched":
        dispatches.set(`${event.agent}#${event.attempt}`, event);
        steps.push({
          ...base,
          type: event.type,
          ...(event.task === null ? {} : { task: event.task }),
          kind: event.kind,
          resumed: event.resumed,
        });
        break;
      case "agent.exited": {
        const dispatch = dispatches.get(`${event.agent}#${event.attempt}`);
        steps.push({
          ...base,
          type: event.type,
          status: event.status,
          ...(!dispatch || dispatch.task === null
            ? {}
            : { task: dispatch.task, kind: dispatch.kind }),
        });
        break;
      }
      case "phase.marked":
        steps.push({
          ...base,
          type: event.type,
          phase: event.phase,
          ...(event.note === undefined ? {} : { note: event.note }),
        });
        break;
    }
  }
  return steps;
}

/** The requirement the host recorded with `mark --title / --issue`; the latest that names one wins. */
function requirement(events: readonly RunEvent[]) {
  let title: string | null = null;
  let issues: number[] = [];
  const branches: string[] = [];
  for (const event of events) {
    if (event.type === "phase.marked") {
      if (event.title !== undefined) title = event.title;
      if (event.issues !== undefined) {
        issues = [...new Set(event.issues)].sort((a, b) => a - b);
      }
    } else if (
      event.type === "agent.dispatched" &&
      !branches.includes(event.branch)
    ) {
      branches.push(event.branch);
    }
  }
  return { title, issues, branches };
}

function oldest(times: readonly string[]): string | null {
  return [...times].sort()[0] ?? null;
}

/** The newest live lane, else the newest lane. */
function latestLane(lanes: readonly AgentLane[]): RunLaneSummary | null {
  const live = lanes.filter(
    (lane) => lane.status === "running" || lane.status === "starting",
  );
  const lane = live.at(-1) ?? lanes.at(-1);
  if (!lane) return null;
  return {
    role: lane.role,
    kind: lane.kind,
    model: lane.model,
    effort: lane.effort,
    model_source: lane.model_source,
    status: lane.status,
    started_at: lane.started_at,
  };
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
  const warnings: BoardMessage[] = [];
  if (snapshot.malformed_lines > 0) {
    warnings.push({
      code: "malformedLines",
      vars: { n: snapshot.malformed_lines },
    });
  }
  if (snapshot.run_error) {
    warnings.push({
      code: "runJsonError",
      vars: { error: snapshot.run_error },
    });
  }
  const lanes = eventLanes(events, snapshot);
  if (!limited) fallback(lanes, snapshot, warnings);
  const metadata = new Map<
    string,
    { order: number; verdict_at: string | null; sent_back_by: string | null }
  >();
  const reworks: ReworkRecord[] = [];
  let order = 0;
  for (const [position, event] of events.entries()) {
    if (event.type === "task.added") {
      if (!metadata.has(event.task)) {
        metadata.set(event.task, {
          order,
          verdict_at: null,
          sent_back_by: null,
        });
      }
      order++;
    } else if (event.type === "task.status") {
      const task = metadata.get(event.task);
      if (!task) continue;
      if (event.verdict !== undefined) task.verdict_at = event.at;
      if (event.status === "rework" && event.by !== undefined) {
        task.sent_back_by = event.by;
        if (metadata.has(event.by)) {
          reworks.push({
            index: position + 1,
            at: event.at,
            from: event.by,
            to: event.task,
            note: event.note ?? null,
          });
        }
      }
    } else if (event.type === "agent.dispatched" && event.task !== null) {
      const task = metadata.get(event.task);
      if (task) task.verdict_at = null;
    }
  }
  const reduced = reduceTasks(events);
  const subTickets = reduced.filter((task) => task.branch !== null);
  const subTicketIds = new Set(subTickets.map((task) => task.id));
  const tasks = reduced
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
        verdict: task.verdict,
        verdict_at: metadata.get(task.id)?.verdict_at ?? null,
        sent_back_by: metadata.get(task.id)?.sent_back_by ?? null,
        created_at: task.created_at,
        order: metadata.get(task.id)?.order ?? 0,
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
  // A merged run is done: a task that failed and was replaced stays in its history.
  const merged = tasks.some(
    (task) => task.id === "merge" && task.status === "done",
  );
  const host = managedHost(events);
  // Before its first record the host is the only thing to show, so say what it does.
  if (host && !phases.length && !tasks.length && !lanes.length) {
    const atWork =
      host.state === "working" || (host.state === "waiting" && !host.turns);
    if (!limited && snapshot.host_interrupted) host.state = "interrupted";
    else if (atWork) host.state = "preparing";
  }
  // A blocked host needs the user as much as a question does.
  const status: RunStatus =
    host?.state === "stopped"
      ? "idle"
      : counts.waiting_user > 0 ||
          host?.state === "blocked" ||
          host?.state === "interrupted"
        ? "waiting-user"
        : activeAgents > 0 ||
            counts.running > 0 ||
            host?.state === "working" ||
            host?.state === "preparing"
          ? "active"
          : merged
            ? "done"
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
      level: runLevel(events),
      status,
      phase: phases.at(-1)?.phase ?? null,
      counts,
      active_agents: activeAgents,
      lanes: lanes.length,
      waiting: tasks
        .filter((task) => task.status === "waiting-user")
        .map(({ id, title }) => ({ id, title })),
      host,
      // A replay shows the run as of its events; run.json reflects later times.
      updated_at:
        newest(events.map((event) => event.at)) ??
        (limited ? null : newest(agentTimes)),
      warnings,
      usage: sumUsage([
        ...lanes.flatMap((lane) => (lane.usage ? [lane.usage] : [])),
        ...(host?.usage ? [host.usage] : []),
      ]),
      ...requirement(events),
      requirement_title: snapshot.requirement_title,
      started_at:
        events[0]?.at ??
        (limited
          ? null
          : oldest(snapshot.run?.agents.map((a) => a.started_at) ?? [])),
      latest_lane: latestLane(lanes),
      sub_tickets: subTickets.map((task) => ({
        id: task.id,
        number: task.issue?.number ?? null,
        url: task.issue?.url.startsWith("https://github.com/")
          ? task.issue.url
          : null,
        title: task.title,
        status: task.status,
        after: task.after.filter((id) => subTicketIds.has(id)),
        lane: latestLane(lanes.filter((lane) => lane.task === task.id)),
      })),
    },
    phases,
    tasks,
    lanes,
    files: snapshot.files,
    decisions: decisions.reverse().slice(0, 3),
    event_count: snapshot.events.length,
    as_of: limited ? (events.at(-1)?.at ?? null) : null,
    reworks,
    flow_steps: flowSteps(snapshot.events),
    talk: buildTalk(events, snapshot),
  };
}

/** The managed host as of these events; null when the run has none. */
function managedHost(events: readonly RunEvent[]): ManagedHost | null {
  let host: ManagedHost | null = null;
  const next = (change: Partial<ManagedHost>) => {
    host = {
      state: "waiting",
      note: null,
      turns: 0,
      model: null,
      effort: null,
      context_used: null,
      usage: null,
      ...host,
      ...change,
    };
  };
  for (const event of events) {
    switch (event.type) {
      case "host.started":
        next({ state: "waiting", note: null });
        break;
      case "host.turn_started":
        next({
          state: "working",
          turns: event.turn,
          ...(event.model === undefined ? {} : { model: event.model }),
          effort: event.effort ?? null,
        });
        break;
      case "host.turn_ended":
        next({
          state: "waiting",
          ...(event.model === undefined ? {} : { model: event.model }),
          ...(event.usage?.context_used === undefined
            ? {}
            : { context_used: event.usage.context_used }),
        });
        break;
      case "host.blocked":
        next({ state: "blocked", note: event.note });
        break;
      case "host.closed":
        next({
          state: event.status === "done" ? "closed" : "stopped",
          note: event.note ?? null,
        });
        break;
      default:
        break;
    }
  }
  if (host) next({ usage: hostUsage(events) ?? null });
  return host;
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
