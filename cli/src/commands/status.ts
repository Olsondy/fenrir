import { readEvents } from "../events/log.js";
import { reduceTasks, type Task } from "../events/tasks.js";
import {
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

function taskTable(tasks: Task[]): string[] {
  if (tasks.length === 0) return [];
  return [
    "",
    "TASK\tOWNER\tSTATUS\tAFTER\tATTEMPTS\tTITLE",
    ...tasks.map((task) =>
      [
        task.id,
        task.owner,
        task.status,
        task.after.join(",") || "-",
        task.attempts.length,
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
  // Host records may exist before the first dispatch creates run.json.
  const run: RunRecord = await readRun(root, id).catch((error: unknown) => {
    if (isMissingRun(error) && events.length > 0) return { id, agents: [] };
    throw error;
  });
  const tasks = reduceTasks(events);
  const agents = run.agents.map((agent) => ({
    ...agent,
    elapsed: Math.max(
      0,
      (Date.parse(agent.ended_at ?? new Date().toISOString()) -
        Date.parse(agent.started_at)) /
        1000,
    ),
  }));
  if (options.json) {
    return JSON.stringify({
      run: id,
      agents,
      ...(tasks.length > 0 ? { tasks } : {}),
    });
  }
  return [
    `Run: ${id}`,
    "AGENT\tROLE\tKIND\tSTATUS\tELAPSED\tEXIT CODE\tLOG",
    ...agents.map((agent) =>
      [
        agent.name,
        agent.role,
        agent.kind,
        agent.status,
        `${agent.elapsed.toFixed(1)}s`,
        agent.exit_code ?? "-",
        agent.log,
      ].join("\t"),
    ),
    ...taskTable(tasks),
  ].join("\n");
}
