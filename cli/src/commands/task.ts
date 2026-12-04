import { relative, resolve, sep } from "node:path";
import { loadConfig } from "../config/index.js";
import { appendEvent, readEvents } from "../events/log.js";
import {
  type Phase,
  phaseSchema,
  type TaskStatus,
  taskStatusSchema,
  taskVerdictSchema,
} from "../events/schema.js";
import { reduceTasks } from "../events/tasks.js";
import { isInside } from "../run/paths.js";
import {
  currentRun,
  projectPaths,
  validateId,
  withRunLock,
} from "../run/store.js";

export interface TaskAddOptions {
  run?: string;
  title: string;
  owner: string;
  after?: string[];
}

export interface TaskSetOptions {
  run?: string;
  note?: string;
  ref?: string;
  verdict?: string;
  by?: string;
}

export interface MarkOptions {
  run?: string;
  note?: string;
}

async function selectRun(root: string, run: string | undefined) {
  const id = run ?? (await currentRun(root));
  if (!id) {
    throw new Error("No current run. Pass --run <id>.");
  }
  return validateId(id);
}

function required(value: string, flag: string): string {
  if (!value.trim()) throw new Error(`Provide a non-empty ${flag}.`);
  return value;
}

/** A project-relative, forward-slash path, so records hold no local paths. */
function projectRelative(root: string, cwd: string, path: string): string {
  const file = resolve(cwd, required(path, "--ref"));
  if (!isInside(root, file)) {
    throw new Error(`--ref must point to a file inside the project: ${path}`);
  }
  return relative(root, file).split(sep).join("/");
}

export async function taskAdd(
  task: string,
  options: TaskAddOptions,
  cwd = process.cwd(),
): Promise<string> {
  validateId(task, "task");
  const after = options.after ?? [];
  for (const id of after) validateId(id, "task");
  if (after.includes(task))
    throw new Error(`Task "${task}" cannot depend on itself.`);
  const title = required(options.title, "--title");
  const { root } = await projectPaths(cwd);
  const run = await selectRun(root, options.run);
  const config = await loadConfig(root);
  const owners = ["host", "user", ...Object.keys(config.roles)];
  if (!owners.includes(options.owner)) {
    throw new Error(
      `Unknown owner "${options.owner}". Use one of: ${owners.join(", ")}.`,
    );
  }
  await withRunLock(root, async () => {
    const known = new Set(
      reduceTasks(await readEvents(root, run)).map((entry) => entry.id),
    );
    if (known.has(task))
      throw new Error(`Task "${task}" already exists in run "${run}".`);
    const missing = after.filter((id) => !known.has(id));
    if (missing.length > 0) {
      throw new Error(
        `Unknown --after task(s) in run "${run}": ${missing.join(", ")}. Add them first.`,
      );
    }
    await appendEvent(root, run, {
      source: "host",
      type: "task.added",
      task,
      title,
      owner: options.owner,
      after: [...new Set(after)],
    });
  });
  return `Added task ${task} to run ${run}.`;
}

export async function taskSet(
  task: string,
  status: string,
  options: TaskSetOptions,
  cwd = process.cwd(),
): Promise<string> {
  validateId(task, "task");
  const parsed = taskStatusSchema.safeParse(status);
  if (!parsed.success) {
    throw new Error(
      `Invalid status "${status}". Use one of: ${taskStatusSchema.options.join(", ")}.`,
    );
  }
  const next: TaskStatus = parsed.data;
  if (options.verdict !== undefined && next !== "done") {
    throw new Error('--verdict is only valid with status "done".');
  }
  const verdict =
    options.verdict === undefined
      ? undefined
      : taskVerdictSchema.safeParse(options.verdict);
  if (verdict && !verdict.success) {
    throw new Error(
      `Invalid verdict "${options.verdict}". Use one of: passed, needs_changes.`,
    );
  }
  if (options.by !== undefined) {
    if (next !== "rework") {
      throw new Error('--by is only valid with status "rework".');
    }
    validateId(options.by, "task");
    if (options.by === task) {
      throw new Error(`Task "${task}" cannot be sent back by itself.`);
    }
  }
  if ((next === "failed" || next === "dropped") && !options.note?.trim()) {
    throw new Error(`Status "${next}" needs --note with the reason.`);
  }
  const { root } = await projectPaths(cwd);
  const run = await selectRun(root, options.run);
  const ref =
    options.ref === undefined
      ? undefined
      : projectRelative(root, cwd, options.ref);
  await withRunLock(root, async () => {
    const tasks = reduceTasks(await readEvents(root, run));
    if (!tasks.some((entry) => entry.id === task)) {
      throw new Error(
        `Unknown task "${task}" in run "${run}". Add it with fenrir task add.`,
      );
    }
    if (
      options.by !== undefined &&
      !tasks.some((entry) => entry.id === options.by)
    ) {
      throw new Error(
        `Unknown --by task "${options.by}" in run "${run}". Add it first.`,
      );
    }
    await appendEvent(root, run, {
      source: "host",
      type: "task.status",
      task,
      status: next,
      ...(options.note?.trim() ? { note: options.note } : {}),
      ...(ref === undefined ? {} : { ref }),
      ...(verdict?.success ? { verdict: verdict.data } : {}),
      ...(options.by === undefined ? {} : { by: options.by }),
    });
  });
  return `Task ${task} is ${next} in run ${run}.`;
}

export async function mark(
  phase: string,
  options: MarkOptions,
  cwd = process.cwd(),
): Promise<string> {
  const parsed = phaseSchema.safeParse(phase);
  if (!parsed.success) {
    throw new Error(
      `Invalid phase "${phase}". Use one of: ${phaseSchema.options.join(", ")}.`,
    );
  }
  const next: Phase = parsed.data;
  const { root } = await projectPaths(cwd);
  const run = await selectRun(root, options.run);
  await appendEvent(root, run, {
    source: "host",
    type: "phase.marked",
    phase: next,
    ...(options.note?.trim() ? { note: options.note } : {}),
  });
  return `Run ${run} is in phase ${next}.`;
}
