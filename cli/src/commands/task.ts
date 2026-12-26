import { readFile } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";
import type { Readable } from "node:stream";
import { detectRepo, runGh } from "../board/github.js";
import { loadConfig } from "../config/index.js";
import { runLevel } from "../events/level.js";
import { appendEvent, appendEvents, readEvents } from "../events/log.js";
import {
  type NewEvent,
  type Phase,
  phaseSchema,
  type RunEvent,
  type TaskStatus,
  taskStatusSchema,
  taskVerdictSchema,
} from "../events/schema.js";
import { reduceTasks } from "../events/tasks.js";
import {
  behindReason,
  commitsBehind,
  pullRequests,
  subTicketReasons,
} from "../host/merge.js";
import { missingLevelAgreement, missingSignoff } from "../host/rules.js";
import { type HostRecord, isFinished, readHost } from "../host/state.js";
import { branchesOverlap, isInside } from "../run/paths.js";
import { selectRun } from "../run/select.js";
import { projectPaths, validateId, withRunLock } from "../run/store.js";

import { parseBatch } from "./batch.js";
import { requireFreeBranch, validateBranch } from "./dispatch.js";
import { parseLevel } from "./level.js";

export interface TaskAddOptions {
  run?: string;
  title: string;
  owner: string;
  after?: string[];
  branch?: string;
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
  level?: string;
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

type AddedEvent = Extract<NewEvent, { type: "task.added" }>;
type StatusEvent = Extract<NewEvent, { type: "task.status" }>;
type MarkedEvent = Extract<NewEvent, { type: "phase.marked" }>;

function prepareAdd(task: string, options: TaskAddOptions): AddedEvent {
  validateId(task, "task");
  const after = options.after ?? [];
  for (const id of after) validateId(id, "task");
  if (after.includes(task))
    throw new Error(`Task "${task}" cannot depend on itself.`);
  const title = required(options.title, "--title");
  return {
    source: "host",
    type: "task.added",
    task,
    title,
    owner: options.owner,
    after: [...after],
    ...(options.branch === undefined ? {} : { branch: options.branch }),
  };
}

function validateOwner(
  options: Pick<TaskAddOptions, "owner">,
  owners: string[],
): void {
  if (!owners.includes(options.owner)) {
    throw new Error(
      `Unknown owner "${options.owner}". Use one of: ${owners.join(", ")}.`,
    );
  }
}

/** `failedAdds` are tasks whose own entry is already reported: references to them are no further problem. */
function validateAdd(
  event: AddedEvent,
  run: string,
  events: readonly RunEvent[],
  failedAdds: ReadonlySet<string> = new Set(),
): AddedEvent {
  const task = event.task;
  const known = new Set(reduceTasks(events).map((entry) => entry.id));
  if (known.has(task))
    throw new Error(`Task "${task}" already exists in run "${run}".`);
  const missing = event.after.filter(
    (id) => !known.has(id) && !failedAdds.has(id),
  );
  if (missing.length > 0) {
    throw new Error(
      `Unknown --after task(s) in run "${run}": ${missing.join(", ")}. Add them first.`,
    );
  }
  return { ...event, after: [...new Set(event.after)] };
}

export async function taskAdd(
  task: string,
  options: TaskAddOptions,
  cwd = process.cwd(),
): Promise<string> {
  const event = prepareAdd(task, options);
  const { root } = await projectPaths(cwd);
  const run = selectRun(root, options.run);
  const config = await loadConfig(root);
  validateOwner(options, ["host", "user", ...Object.keys(config.roles)]);
  await withRunLock(root, async () => {
    const events = await readEvents(root, run);
    await validateSubTicket(
      root,
      run,
      event,
      events,
      config.sub_tickets.max_count,
    );
    const validated = validateAdd(event, run, events);
    await appendEvent(root, run, validated);
  });
  return `Added task ${task} to run ${run}.`;
}

async function validateSubTicket(
  root: string,
  run: string,
  event: AddedEvent,
  events: readonly RunEvent[],
  maxCount: number,
): Promise<void> {
  if (event.branch === undefined) return;
  if (runLevel(events) === "lite")
    throw new Error(
      "A lite run is not split. The user has to agree to level full first.",
    );
  await validateBranch(root, event.branch);
  const host = await readHost(root, run);
  const tasks = reduceTasks(events).filter((task) => task.branch !== null);
  const conflict = [host?.branch, ...tasks.map((task) => task.branch)].find(
    (branch) => branch != null && branchesOverlap(event.branch ?? "", branch),
  );
  if (conflict)
    throw new Error(
      `Branch "${event.branch}" conflicts with "${conflict}". Choose a separate branch such as feat/x-1, without nesting.`,
    );
  if (tasks.filter((task) => task.status !== "dropped").length >= maxCount)
    throw new Error(
      `The sub_tickets.max_count limit is ${maxCount}. Drop a task that is no longer needed, or raise the limit before adding another sub-ticket.`,
    );
  await requireFreeBranch(root, run, event.branch);
}

async function requireSubTicketsMerged(
  root: string,
  run: string,
  events?: readonly RunEvent[],
): Promise<void> {
  const host = await readHost(root, run);
  if (!host || isFinished(host.state)) return;
  const reasons = await subTicketReasons(
    root,
    host,
    reduceTasks(events ?? (await readEvents(root, run))),
  );
  if (reasons.length) throw new Error(reasons.join("\n"));
}

/**
 * Why the run may not enter the merge phase yet, or undefined. The latest
 * review verdict decides: work a review sent back needs a later review that
 * passes, or the user's decision in a task that depends on that review.
 */
export function unreviewedFix(
  events: readonly RunEvent[],
  level = runLevel(events),
): string | undefined {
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
  if (decided) return undefined;
  const question = `ask the user in a task added with --owner user --after ${review}`;
  if (level === "lite")
    return `Review "${review}" asked for changes. Finish the corrections and ${question} before marking merge.`;
  return `Review "${review}" asked for changes and no later review passed. Dispatch another review, or ${question}.`;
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

function prepareSet(
  task: string,
  status: string,
  options: TaskSetOptions,
): StatusEvent {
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
  return {
    source: "host",
    type: "task.status",
    task,
    status: next,
    ...(options.note?.trim() ? { note: options.note } : {}),
    ...(verdict?.success ? { verdict: verdict.data } : {}),
    ...(options.by === undefined ? {} : { by: options.by }),
  };
}

function validateSet(
  event: StatusEvent,
  run: string,
  events: readonly RunEvent[],
  failedAdds: ReadonlySet<string> = new Set(),
): void {
  const known = new Set([
    ...reduceTasks(events).map((entry) => entry.id),
    ...failedAdds,
  ]);
  if (!known.has(event.task)) {
    throw new Error(
      `Unknown task "${event.task}" in run "${run}". Add it with fenrir task add.`,
    );
  }
  if (event.by !== undefined && !known.has(event.by)) {
    throw new Error(
      `Unknown --by task "${event.by}" in run "${run}". Add it first.`,
    );
  }
}

function setRef(
  event: StatusEvent,
  options: TaskSetOptions,
  root: string,
  cwd: string,
): StatusEvent {
  return options.ref === undefined
    ? event
    : { ...event, ref: projectRelative(root, cwd, options.ref) };
}

export async function taskSet(
  task: string,
  status: string,
  options: TaskSetOptions,
  cwd = process.cwd(),
): Promise<string> {
  const prepared = prepareSet(task, status, options);
  const { root } = await projectPaths(cwd);
  const run = selectRun(root, options.run);
  const event = setRef(prepared, options, root, cwd);
  await withRunLock(root, async () => {
    validateSet(event, run, await readEvents(root, run));
    await appendEvent(root, run, event);
  });
  return `Task ${task} is ${event.status} in run ${run}.`;
}

function prepareMark(phase: string, options: MarkOptions): MarkedEvent {
  const level =
    options.level === undefined ? undefined : parseLevel(options.level);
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
  return {
    source: "host",
    type: "phase.marked",
    phase: next,
    ...(level === undefined ? {} : { level }),
    ...(options.note?.trim() ? { note: options.note } : {}),
    ...(options.title !== undefined ? { title: options.title.trim() } : {}),
    ...(issues.length > 0 ? { issues } : {}),
  };
}

function validateMark(
  event: MarkedEvent,
  host: HostRecord | null,
  events: readonly RunEvent[],
  signoffPending = false,
): void {
  if (host && event.level !== undefined) {
    const reason = missingLevelAgreement(host, events, event.level);
    if (reason) throw new Error(reason);
  }
  const reason =
    event.phase === "build" && host
      ? missingSignoff(
          signoffPending ? { user_answers: [] } : host,
          events,
          event.level,
        )
      : event.phase === "merge"
        ? unreviewedFix(events, event.level)
        : undefined;
  if (reason) throw new Error(reason);
}

export async function mark(
  phase: string,
  options: MarkOptions,
  cwd = process.cwd(),
): Promise<string> {
  const event = prepareMark(phase, options);
  const { root } = await projectPaths(cwd);
  const run = selectRun(root, options.run);
  if (event.phase === "merge") {
    await requireSubTicketsMerged(root, run);
    await requireCurrentBase(root, run);
  }
  const record = async () => {
    const host =
      event.phase === "build" || event.level !== undefined
        ? await readHost(root, run)
        : null;
    const events =
      host || event.phase === "merge" ? await readEvents(root, run) : [];
    validateMark(event, host, events);
    await appendEvent(root, run, event);
  };
  if (event.level !== undefined) await withRunLock(root, record);
  else await record();
  return `Run ${run} is in phase ${event.phase}.`;
}

async function requireCurrentBase(root: string, run: string): Promise<void> {
  const host = await readHost(root, run);
  if (!host || isFinished(host.state)) return;
  const config = await loadConfig(root);
  if (!config.host || config.host.max_open <= 1) return;
  const gh = (await detectRepo(root)) ? runGh(root) : null;
  const [pr] = gh ? await pullRequests(gh, host.branch) : [];
  if (gh) {
    if (pr?.state === "MERGED") return;
    if (pr?.state !== "OPEN")
      throw new Error(
        "There is no open pull request. Open one, then mark merge again.",
      );
  }
  const base = pr?.base ?? host.base;
  const behind = await commitsBehind({
    root,
    branch: host.branch,
    base,
    head: pr?.head ?? host.head,
    gh,
  });
  if (behind) throw new Error(behindReason(behind, base));
}

export async function taskBatch(
  options: { run?: string; file?: string },
  cwd = process.cwd(),
  input: Readable & { isTTY?: boolean } = process.stdin,
): Promise<string> {
  let bytes: Buffer;
  if (options.file !== undefined) {
    bytes = await readFile(resolve(cwd, options.file));
  } else {
    if (input.isTTY) {
      throw new Error(
        "Provide batch input through stdin with a heredoc, or pass --file <file> (UTF-8).",
      );
    }
    const chunks: Buffer[] = [];
    for await (const chunk of input)
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    bytes = Buffer.concat(chunks);
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true })
      .decode(bytes)
      .replace(/^\uFEFF/, "");
  } catch {
    throw new Error("Batch input is not UTF-8. Save the input as UTF-8.");
  }
  const { entries, problems } = parseBatch(text);
  if (entries.length === 0 && problems.length === 0) {
    throw new Error(
      "Nothing was recorded. Batch input must contain at least one entry.",
    );
  }
  const { root } = await projectPaths(cwd);
  const run = selectRun(root, options.run);
  let owners: string[] = [];
  let maxCount = 4;
  let configError: unknown;
  if (entries.some((entry) => entry.kind === "add")) {
    try {
      const config = await loadConfig(root);
      owners = ["host", "user", ...Object.keys(config.roles)];
      maxCount = config.sub_tickets.max_count;
    } catch (error) {
      configError = error;
    }
  }
  const pending: NewEvent[] = [];
  let mergeError: Error | undefined;
  if (
    entries.some((entry) => entry.kind === "mark" && entry.phase === "merge")
  ) {
    try {
      await requireCurrentBase(root, run);
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      mergeError = error;
    }
  }
  await withRunLock(root, async () => {
    const events = await readEvents(root, run);
    const host = entries.some(
      (entry) =>
        entry.kind === "mark" &&
        (entry.phase === "build" || entry.options.level !== undefined),
    )
      ? await readHost(root, run)
      : null;
    let signoffPending = false;
    const failedAdds = new Set<string>();
    for (const entry of entries) {
      if (entry.kind === "invalid") {
        if (entry.failedAdd) failedAdds.add(entry.failedAdd);
        continue;
      }
      try {
        let event: NewEvent;
        switch (entry.kind) {
          case "add":
            event = prepareAdd(entry.task, entry.options);
            if (configError) throw configError;
            validateOwner(entry.options, owners);
            await validateSubTicket(root, run, event, events, maxCount);
            event = validateAdd(event, run, events, failedAdds);
            break;
          case "set":
            event = setRef(
              prepareSet(entry.task, entry.status, entry.options),
              entry.options,
              root,
              cwd,
            );
            validateSet(event, run, events, failedAdds);
            break;
          case "mark":
            event = prepareMark(entry.phase, entry.options);
            validateMark(event, host, events, signoffPending);
            if (event.phase === "merge" && mergeError) throw mergeError;
            if (event.phase === "merge")
              await requireSubTicketsMerged(root, run, events);
            // An existing answer cannot approve a sign-off begun by this batch.
            if (event.phase === "signoff") signoffPending = true;
            break;
        }
        pending.push(event);
        events.push({
          ...event,
          run,
          at: new Date().toISOString(),
        });
      } catch (error) {
        if (!(error instanceof Error)) throw error;
        if (entry.kind === "add") failedAdds.add(entry.task);
        problems.push({ line: entry.line, message: error.message });
      }
    }
    if (problems.length > 0) {
      throw new Error(
        [
          "Nothing was recorded.",
          ...problems
            .sort((a, b) => a.line - b.line)
            .map((problem) => `Line ${problem.line}: ${problem.message}`),
        ].join("\n"),
      );
    }
    await appendEvents(root, run, pending);
  });
  const added = pending.filter((event) => event.type === "task.added").length;
  const set = pending.filter((event) => event.type === "task.status").length;
  const phase = pending
    .flatMap((event) => (event.type === "phase.marked" ? [event.phase] : []))
    .at(-1);
  const parts = [
    ...(added ? [`${added} ${added === 1 ? "task" : "tasks"} added`] : []),
    ...(set ? [`${set} ${set === 1 ? "status" : "statuses"} set`] : []),
    ...(phase ? [`phase ${phase}`] : []),
  ];
  return `Recorded ${pending.length} ${pending.length === 1 ? "update" : "updates"} in run ${run}: ${parts.join(", ")}.`;
}
