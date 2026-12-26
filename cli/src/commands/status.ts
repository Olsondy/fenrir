import { runLevel } from "../events/level.js";
import { readEvents } from "../events/log.js";
import type { TokenUsage } from "../events/schema.js";
import { reduceTasks, type Task } from "../events/tasks.js";
import {
  attemptKey,
  attemptUsage,
  hostUsage,
  sumUsage,
} from "../events/usage.js";
import { type HostRecord, isFinished, readHost } from "../host/state.js";
import {
  agentSummary,
  currentRun,
  isMissingRun,
  projectPaths,
  type RunRecord,
  readRun,
} from "../run/store.js";

export interface StatusOptions {
  run?: string;
  json?: boolean;
}

function count(value: number | undefined): string {
  if (value === undefined) return "-";
  if (value >= 1e6) return `${(value / 1e6).toFixed(1)}M`;
  if (value >= 1e3) return `${Math.round(value / 1e3)}k`;
  return String(value);
}

/** Input/output tokens and cost in one cell; "-" when nothing was reported. */
function usageText(usage: TokenUsage | null | undefined): string {
  if (!usage) return "-";
  const parts = [];
  if (usage.input_tokens !== undefined || usage.output_tokens !== undefined) {
    parts.push(
      `in ${count(usage.input_tokens)} out ${count(usage.output_tokens)}`,
    );
  }
  if (usage.cost) {
    parts.push(`${usage.cost.amount.toFixed(2)} ${usage.cost.currency}`);
  }
  return parts.join(", ") || "-";
}

/** The run total line; none when nothing printable was reported. */
export function usageLine(total: TokenUsage | null): string[] {
  const text = usageText(total);
  return text === "-" ? [] : [`Usage: ${text}`];
}

function hostLine(host: HostRecord | null): string[] {
  if (!host) return [];
  return [
    `Host: ${host.state}, ${host.turns} turns${host.note ? `: ${host.note}` : ""}`,
    // The board may be gone once nothing keeps it open.
    ...(host.board && !isFinished(host.state) ? [host.board] : []),
  ];
}

function taskTable(tasks: Task[]): string[] {
  if (tasks.length === 0) return [];
  const branch = tasks.some((task) => task.branch !== null);
  const issue = tasks.some((task) => task.issue !== null);
  return [
    "",
    [
      "TASK",
      "OWNER",
      "STATUS",
      "AFTER",
      "ATTEMPTS",
      ...(branch ? ["BRANCH"] : []),
      ...(issue ? ["ISSUE"] : []),
      "TITLE",
    ].join("\t"),
    ...tasks.map((task) =>
      [
        task.id,
        task.owner,
        task.status,
        task.after.join(",") || "-",
        task.attempts.length,
        ...(branch ? [task.branch ?? "-"] : []),
        ...(issue ? [task.issue ? `#${task.issue.number}` : "-"] : []),
        task.title,
      ].join("\t"),
    ),
  ];
}

export async function status(
  options: StatusOptions,
  cwd = process.cwd(),
): Promise<string> {
  const { root } = await projectPaths(cwd);
  const id = options.run ?? (await currentRun(root));
  if (!id) {
    return options.json
      ? JSON.stringify({ run: null, agents: [] })
      : "No runs yet. Start one with fenrir dispatch.";
  }
  const events = await readEvents(root, id);
  const level = runLevel(events);
  // Host records may exist before the first dispatch creates run.json.
  const run: RunRecord = await readRun(root, id).catch((error: unknown) => {
    if (isMissingRun(error) && events.length > 0) return { id, agents: [] };
    throw error;
  });
  const host = await readHost(root, id);
  const tasks = reduceTasks(events);
  const usageByAttempt = attemptUsage(events);
  const hosted = hostUsage(events);
  const total = sumUsage([
    ...[...usageByAttempt.values()].flatMap((entry) =>
      entry.usage ? [entry.usage] : [],
    ),
    ...(hosted ? [hosted] : []),
  ]);
  const agents = run.agents.map((agent) => {
    const { home, ...summary } = agentSummary(agent);
    const reported = usageByAttempt.get(
      attemptKey(agent.name, agent.attempt ?? 1),
    );
    return {
      ...summary,
      ...(home == null ? {} : { home }),
      model: reported?.model ?? agent.model ?? null,
      effort: agent.effort ?? null,
      usage: reported?.usage ?? null,
      elapsed: Math.max(
        0,
        (Date.parse(agent.ended_at ?? new Date().toISOString()) -
          Date.parse(agent.started_at)) /
          1000,
      ),
    };
  });
  if (options.json) {
    return JSON.stringify({
      run: id,
      ...(level === null ? {} : { level }),
      agents,
      ...(total ? { usage: total } : {}),
      ...(host
        ? {
            host: {
              state: host.state,
              turns: host.turns,
              note: host.note,
              board: isFinished(host.state) ? null : host.board,
            },
          }
        : {}),
      ...(tasks.length > 0 ? { tasks } : {}),
    });
  }
  // One list makes the header and the cells, so they cannot drift apart.
  const columns: [string, (agent: (typeof agents)[number]) => string][] = [
    ["AGENT", (agent) => agent.name],
    ["ROLE", (agent) => agent.role],
    ["KIND", (agent) => agent.kind],
    [
      "MODEL",
      (agent) =>
        `${agent.model ?? "vendor default"}${agent.effort ? ` (${agent.effort})` : ""}`,
    ],
    ["STATUS", (agent) => agent.status],
    ["ELAPSED", (agent) => `${agent.elapsed.toFixed(1)}s`],
    ["TOKENS", (agent) => usageText(agent.usage)],
    ["EXIT CODE", (agent) => String(agent.exit_code ?? "-")],
    ["LOG", (agent) => agent.log],
  ];
  if (agents.some((agent) => agent.home != null))
    columns.splice(4, 0, ["HOME", (agent) => agent.home ?? "-"]);
  return [
    `Run: ${id}`,
    ...(level === null ? [] : [`Level: ${level}`]),
    ...hostLine(host),
    columns.map(([title]) => title).join("\t"),
    ...agents.map((agent) => columns.map(([, cell]) => cell(agent)).join("\t")),
    ...usageLine(total),
    ...taskTable(tasks),
  ].join("\n");
}
