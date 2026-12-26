import { randomUUID } from "node:crypto";
import { readdir, stat, writeFile } from "node:fs/promises";
import { uptime } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { blockReasonSchema } from "../events/schema.js";
import {
  agentSummarySchema,
  atomicWrite,
  isValidId,
  readReplaced,
  runDirectory,
  withRunLock,
} from "../run/store.js";

/** `running` and the two `waiting-` states below it need a live supervisor. */
const hostStateSchema = z.enum([
  "running",
  "waiting-agent",
  "waiting-checks",
  "waiting-user",
  "blocked",
  "closed",
  "stopped",
]);
export type HostState = z.infer<typeof hostStateSchema>;

const queuedCardSchema = z.object({
  id: z.string(),
  after: z.string().nullable(),
  from: z.string().optional(),
  task: z.string(),
  role: z.string(),
  branch: z.string(),
  promptFile: z.string(),
  resume: z.string().optional(),
  newSession: z.boolean().optional(),
  attachDiff: z.string().optional(),
});
export type QueuedCard = z.infer<typeof queuedCardSchema>;

const queueBreakSchema = z.object({
  reason: z.string(),
  tasks: z.array(z.string()),
});

const hostRecordSchema = z.object({
  run: z.string(),
  branch: z.string(),
  /** The main checkout's branch when the run started; a run without GitHub merges into it. */
  base: z.string(),
  base_commit: z.string(),
  /** The branch's last known commit; the branch may be deleted after the merge. */
  head: z.string(),
  after_run: z.string().nullable(),
  session_id: z.string().nullable(),
  state: hostStateSchema,
  /** The supervisor that owns this record; another one's writes are refused. */
  supervisor: z.string().nullable(),
  turns: z.number().int().nonnegative(),
  turn_limit: z.number().int().positive(),
  /** The host process of the current turn. */
  turn: z
    .object({ pid: z.number().int().positive(), at: z.iso.datetime() })
    .nullable(),
  /** The preflight commands ran. */
  probed: z.boolean(),
  /** The host has the requirement. */
  briefed: z.boolean(),
  /** Tell the host at its next turn that it was interrupted. */
  resumed: z.boolean(),
  queue: z.array(queuedCardSchema).default([]),
  start_failures: z
    .array(z.object({ task: z.string(), reason: z.string() }))
    .default([]),
  chain_results: z.array(agentSummarySchema).default([]),
  /** The current link, including the last one after the queue becomes empty. */
  chain: z.string().nullable().default(null),
  queue_break: queueBreakSchema.nullable().default(null),
  /** News given to the current turn, committed as delivered only on success. */
  turn_news: z
    .object({
      turn: z.number().int().positive(),
      agents: z.array(z.string()),
      queue_break: queueBreakSchema.nullable(),
    })
    .nullable()
    .default(null),
  /** Retried with a new session until its first turn succeeds. */
  fresh: z.boolean().default(false),
  /** `agent#attempt` results a finished turn has received. */
  delivered: z.array(z.string()),
  /** Answers no finished turn has received yet. */
  answers: z.array(z.object({ task: z.string(), text: z.string() })),
  /** The questions those answers, or the last delivered ones, belong to. */
  answered: z.array(z.string()),
  /** When the user answered which task, as `fenrir host answer` recorded it. */
  user_answers: z.array(z.object({ task: z.string(), at: z.iso.datetime() })),
  /** The commit whose check results the host has received. */
  checks_reported: z.string().nullable(),
  /** Reminders in a row that changed nothing. */
  reminders: z.number().int().nonnegative(),
  /** What the last turn was not allowed to do. */
  denied: z.array(z.string()),
  /** The board's address, or why it did not start; null until the first task is recorded. */
  board: z.string().nullable().default(null),
  /** The host's last words, for the front. */
  message: z.string(),
  reason: blockReasonSchema.nullable(),
  note: z.string().nullable(),
  /** The user asked to stop, and why. */
  stop: z.string().nullable(),
  started_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});
export type HostRecord = z.infer<typeof hostRecordSchema>;

/** The run's host was handed to another supervisor. */
export class HostTakenOverError extends Error {
  constructor(run: string) {
    super(`Another supervisor took over the host of run "${run}".`);
    this.name = "HostTakenOverError";
  }
}

export function isFinished(state: HostState): boolean {
  return state === "closed" || state === "stopped";
}

/** States that only a live supervisor can leave. */
export function needsSupervisor(state: HostState): boolean {
  return (
    state === "running" ||
    state === "waiting-agent" ||
    state === "waiting-checks"
  );
}

function hostFile(root: string, run: string): string {
  return join(runDirectory(root, run), "host.json");
}

function beatFile(root: string, run: string): string {
  return join(runDirectory(root, run), "host.beat");
}

export async function readHost(
  root: string,
  run: string,
): Promise<HostRecord | null> {
  const file = hostFile(root, run);
  let content: string;
  try {
    content = await readReplaced(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  try {
    return hostRecordSchema.parse(JSON.parse(content));
  } catch (error) {
    throw new Error(
      `Cannot read the host of run "${run}" at ${file}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
}

/** The run has a managed host that is not finished. */
export async function isManaged(root: string, run: string): Promise<boolean> {
  const host = await readHost(root, run);
  return host !== null && !isFinished(host.state);
}

/** Call while holding withRunLock. */
export async function writeHost(root: string, host: HostRecord): Promise<void> {
  const next = { ...host, updated_at: new Date().toISOString() };
  await atomicWrite(
    hostFile(root, host.run),
    `${JSON.stringify(hostRecordSchema.parse(next), null, 2)}\n`,
  );
}

/** Reads, changes and writes the record under the run lock; `change` may read run state. */
export async function updateHost<T>(
  root: string,
  run: string,
  change: (host: HostRecord) => T | Promise<T>,
): Promise<T> {
  return withRunLock(root, async () => {
    const host = await readHost(root, run);
    if (!host)
      throw new Error(
        `Run "${run}" has no managed host. Start one with fenrir host start.`,
      );
    const result = await change(host);
    await writeHost(root, host);
    return result;
  });
}

/** Runs of this project whose managed host is not finished. */
export async function openHosts(root: string): Promise<string[]> {
  const entries = await readdir(join(root, ".fenrir", "runs"), {
    withFileTypes: true,
  }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const open: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !isValidId(entry.name)) continue;
    if (await isManaged(root, entry.name)) open.push(entry.name);
  }
  return open.sort();
}

export const beatIntervalMs = 2_000;
const beatLimitMs = 20_000;

export async function beat(root: string, run: string): Promise<void> {
  await writeFile(beatFile(root, run), `${process.pid}\n`, { mode: 0o600 });
}

/** The supervisor wrote its heartbeat lately. A process id alone may belong to anyone. */
export async function supervisorAlive(
  root: string,
  run: string,
): Promise<boolean> {
  try {
    const { mtimeMs } = await stat(beatFile(root, run));
    return Date.now() - mtimeMs < beatLimitMs;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/** The process of the last turn still runs, although its supervisor may not. */
export function turnAlive(host: HostRecord): boolean {
  if (!host.turn) return false;
  // Before the last boot: the id now belongs to another process, if any.
  if (Date.parse(host.turn.at) < Date.now() - uptime() * 1000) return false;
  try {
    process.kill(host.turn.pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

export function newSupervisor(): string {
  return randomUUID();
}
