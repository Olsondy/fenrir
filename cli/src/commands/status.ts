import { currentRun, projectPaths, readRun } from "../run/store.js";

export interface StatusOptions {
  run?: string;
  json?: boolean;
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
  const run = await readRun(root, id);
  const agents = run.agents.map((agent) => ({
    ...agent,
    elapsed: Math.max(
      0,
      (Date.parse(agent.ended_at ?? new Date().toISOString()) -
        Date.parse(agent.started_at)) /
        1000,
    ),
  }));
  if (options.json) return JSON.stringify({ run: id, agents });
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
  ].join("\n");
}
