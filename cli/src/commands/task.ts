import { relative, resolve, sep } from "node:path";
import { loadConfig } from "../config/index.js";
import { appendEvent, readEvents } from "../events/log.js";
import {
  type Phase,
  phaseSchema,
  type RunEvent,
  type TaskStatus,
  taskStatusSchema,
  taskVerdictSchema,
} from "../events/schema.js";
import { reduceTasks } from "../events/tasks.js";
import { missingSignoff } from "../host/rules.js";
import { readHost } from "../host/state.js";
import { isInside } from "../run/paths.js";
import { selectRun } from "../run/select.js";
import { projectPaths, validateId, withRunLock } from "../run/store.js";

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
  /** GitHub issue numbers this run works on; repeatable. */
  issue?: string[];
  /** The requirement's title, shown on the tracking board. */
  title?: string;
}

/** Issue numbers as given to `--issue`: positive integers, deduplicated and sorted. */
function issueNumbers(values: readonly string[]): number[] {
  const bad = values.filter((value) => !/^[1-9]\d{0,9}$/.test(value.trim()));
  if (bad.length > 0) {
    throw new Error(
      `Invalid issue number "${bad[0]}". Use a GitHub issue number such as --issue 20.`,
    );
  }
  return [...new Set(values.map((value) => Number(value.trim())))].sort(
    (a, b) => a - b,
  );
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
  const run = selectRun(root, options.run);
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

/**
 * Why the run may not enter the merge phase yet, or undefined. The latest
 * review verdict decides: work a review sent back needs a later review that
 * passes, or the user's decision in a task that depends on that review.
 */
export function unreviewedFix(events: readonly RunEvent[]): string | undefined {
  const latest = events
    .flatMap((event) =>
      event.type === "task.status" && event.verdict !== undefined
        ? [event]
        : [],
    )
    .at(-1);
  if (latest?.verdict !== "needs_changes") return undefined;
  const review = latest.task;
  const decided = reduceTasks(events).some(
    (task) =>
      task.owner === "user" &&
      task.status === "done" &&
      task.after.includes(review),
  );
  return decided
    ? undefined
    : `Review "${review}" asked for changes and no later review passed. Dispatch another review, or ask the user in a task added with --owner user --after ${review}.`;
}

/** Why a record needs `--note`, or undefined: a reader must see what was asked or sent back. */
function noteNeeded(status: TaskStatus, verdict?: string): string | undefined {
  if (status === "waiting-user")
    return 'Status "waiting-user" needs --note with what the user must decide.';
  if (status === "rework")
    return 'Status "rework" needs --note with what is wrong.';
  if (status === "failed" || status === "dropped")
    return `Status "${status}" needs --note with the reason.`;
  if (verdict === "needs_changes")
    return 'Verdict "needs_changes" needs --note with what must change.';
  return undefined;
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
  const missingNote = options.note?.trim()
    ? undefined
    : noteNeeded(next, options.verdict);
  if (missingNote) throw new Error(missingNote);
  const { root } = await projectPaths(cwd);
  const run = selectRun(root, options.run);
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
  const issues = issueNumbers(options.issue ?? []);
  if (options.title !== undefined && !options.title.trim()) {
    throw new Error("Provide a non-empty --title, or leave it out.");
  }
  const { root } = await projectPaths(cwd);
  const run = selectRun(root, options.run);
  if (next === "build") {
    const host = await readHost(root, run);
    const reason = host && missingSignoff(host, await readEvents(root, run));
    if (reason) throw new Error(reason);
  }
  if (next === "merge") {
    const reason = unreviewedFix(await readEvents(root, run));
    if (reason) throw new Error(reason);
  }
  await appendEvent(root, run, {
    source: "host",
    type: "phase.marked",
    phase: next,
    ...(options.note?.trim() ? { note: options.note } : {}),
    ...(options.title !== undefined ? { title: options.title.trim() } : {}),
    ...(issues.length > 0 ? { issues } : {}),
  });
  return `Run ${run} is in phase ${next}.`;
}
