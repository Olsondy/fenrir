import { type ExecFileOptions, execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  type FileHandle,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout } from "node:timers/promises";
import { promisify } from "node:util";
import { z } from "zod";
import { agentKindSchema } from "../config/schema.js";
import { tokenUsageSchema } from "../events/schema.js";
import { isInside, nativePath } from "./paths.js";
import { processExists } from "./process.js";

const execute = promisify(execFile);

/**
 * Runs git. Always without a window: a detached process has no console, so on
 * Windows every console program it starts would otherwise open one on the desktop.
 */
export function git(
  file: string,
  args: readonly string[],
  options: ExecFileOptions = {},
): Promise<{ stdout: string; stderr: string }> {
  return execute(file, args, {
    ...options,
    encoding: "utf8",
    windowsHide: true,
  });
}

export const agentSchema = z.object({
  name: z.string(),
  role: z.string(),
  kind: agentKindSchema,
  session_id: z.string().nullable(),
  pid: z.number().int().positive().nullable(),
  monitor_pid: z.number().int().positive().nullable().optional(),
  worktree: z.string(),
  log: z.string(),
  status: z.enum(["running", "succeeded", "failed"]),
  exit_code: z.number().int().nullable(),
  started_at: z.iso.datetime(),
  ended_at: z.iso.datetime().nullable(),
  final_message_file: z.string(),
  reported_at: z.iso.datetime().nullable().default(null),
  /** 1 for the first attempt, +1 per resume; absent in older records. */
  attempt: z.number().int().positive().optional(),
  /** Task this attempt works on (`dispatch --task`). */
  task: z.string().nullable().optional(),
  /** The role's configured model; null for the vendor default, absent in older records. */
  model: z.string().nullable().optional(),
  /** The configured effort; null when unknown, absent in older records. */
  effort: z.string().nullable().optional(),
  /** Durable queue identity and launch data for a supervisor interrupted before monitor startup. */
  queue_id: z.string().optional(),
  pending_dispatch: z
    .object({
      command: z.array(z.string()),
      stdin: z.string().optional(),
      usageBaseline: tokenUsageSchema.optional(),
      branch: z.string(),
      resumed: z.boolean(),
      sent: z.object({
        file: z.string(),
        excerpt: z.string(),
        chars: z.number(),
        start: z.number(),
        end: z.number(),
      }),
    })
    .optional(),
});

export const runSchema = z.object({
  id: z.string(),
  agents: z.array(agentSchema),
});

export type AgentRecord = z.infer<typeof agentSchema>;
export type RunRecord = z.infer<typeof runSchema>;

/** Observable attempt details, excluding the private launch journal. */
export const agentSummarySchema = agentSchema.omit({
  queue_id: true,
  pending_dispatch: true,
});

export function agentSummary(
  agent: AgentRecord,
): z.infer<typeof agentSummarySchema> {
  const { queue_id: _queue, pending_dispatch: _pending, ...summary } = agent;
  return summary;
}

export function validateId(id: string, label = "run or agent"): string {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(id)) {
    throw new Error(
      `Invalid ${label} id "${id}". Use 1–128 letters, digits, underscores or hyphens, starting with a letter or digit.`,
    );
  }
  return id;
}

export function isValidId(id: string): boolean {
  return /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(id);
}

export async function projectPaths(cwd = process.cwd()) {
  const { stdout: common } = await git(
    "git",
    ["rev-parse", "--path-format=absolute", "--git-common-dir"],
    { cwd },
  );
  const { stdout: worktrees } = await git(
    "git",
    ["worktree", "list", "--porcelain", "-z"],
    { cwd },
  );
  const first = worktrees.split("\0")[0];
  if (!first?.startsWith("worktree ")) {
    throw new Error(
      "Cannot locate the main checkout. Run inside a Git worktree.",
    );
  }
  return {
    root: nativePath(first.slice("worktree ".length)),
    commonDir: nativePath(common.trim()),
  };
}

export function runDirectory(root: string, id: string): string {
  return join(root, ".fenrir", "runs", validateId(id));
}

const transientWindowsCodes = new Set(["EPERM", "EACCES", "EBUSY"]);

/**
 * Windows refuses to replace or open a file while another process holds or
 * is replacing it (a concurrent `watch` reading run.json, an antivirus scan).
 * Those failures clear within milliseconds, so retry them for a bounded time.
 */
export async function retryTransient<T>(
  operation: () => Promise<T>,
  platform: NodeJS.Platform = process.platform,
): Promise<T> {
  const deadline = performance.now() + 5_000;
  for (let delay = 5; ; delay = Math.min(delay * 2, 100)) {
    try {
      return await operation();
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "";
      if (
        platform !== "win32" ||
        !transientWindowsCodes.has(code) ||
        performance.now() >= deadline
      )
        throw error;
      await setTimeout(delay);
    }
  }
}

/** Reads a UTF-8 file that atomicWrite may be replacing. A file that is really missing still fails with ENOENT. */
export async function readReplaced(
  file: string,
  options: {
    platform?: NodeJS.Platform;
    read?: (file: string) => Promise<string>;
    list?: (directory: string) => Promise<string[]>;
  } = {},
): Promise<string> {
  const platform = options.platform ?? process.platform;
  const read = options.read ?? ((path: string) => readFile(path, "utf8"));
  const list = options.list ?? ((directory: string) => readdir(directory));
  const deadline = performance.now() + 50;
  let enoentRetries = 0;
  for (;;) {
    try {
      return await retryTransient(() => read(file), platform);
    } catch (error) {
      if (
        platform !== "win32" ||
        (error as NodeJS.ErrnoException).code !== "ENOENT"
      )
        throw error;
      let entries: string[];
      try {
        entries = await list(dirname(file));
      } catch {
        throw error;
      }
      const target = basename(file);
      const replacement = entries.some(
        (entry) =>
          entry === target ||
          (entry.startsWith(`${target}.`) && entry.endsWith(".tmp")),
      );
      if (!replacement) throw error;
      if (enoentRetries >= 3 && performance.now() >= deadline) throw error;
      enoentRetries++;
      await setTimeout(Math.min(5 * 2 ** (enoentRetries - 1), 20));
    }
  }
}

export async function atomicWrite(
  file: string,
  content: string,
): Promise<void> {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, content, { mode: 0o600 });
    await retryTransient(() => rename(temporary, file));
  } catch (error) {
    // Only a failed write leaves the temporary file behind.
    await rm(temporary, { force: true });
    throw error;
  }
}

export class RunLockTimeoutError extends Error {
  constructor() {
    super("Run state lock wait exceeded the caller's deadline.");
    this.name = "RunLockTimeoutError";
  }
}

/** Serialize writers; an optional monotonic deadline limits waiting, with one immediate attempt. */
export async function withRunLock<T>(
  root: string,
  operation: () => Promise<T>,
  options: { deadline?: number } = {},
): Promise<T> {
  const directory = join(root, ".fenrir", "runs");
  await mkdir(directory, { recursive: true });
  const lock = join(directory, ".state.lock");
  const deadline = performance.now() + 10_000;
  const checkDeadline = () => {
    if (
      options.deadline !== undefined &&
      performance.now() >= options.deadline
    ) {
      throw new RunLockTimeoutError();
    }
    if (performance.now() >= deadline) {
      throw new Error(
        `Run state is locked at ${lock}. Retry, or remove the lock if its writer has stopped.`,
      );
    }
  };
  let firstAttempt = true;
  for (;;) {
    if (!firstAttempt) checkDeadline();
    firstAttempt = false;
    try {
      await mkdir(lock);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      checkDeadline();
      await setTimeout(
        Math.min(
          20,
          Math.min(deadline, options.deadline ?? Infinity) - performance.now(),
        ),
      );
    }
  }
  try {
    await writeFile(join(lock, "owner"), `${process.pid}\n`, { mode: 0o600 });
    return await operation();
  } finally {
    await rm(lock, { recursive: true, force: true });
  }
}

/** Far above any normal checkout: the owner may be creating a large worktree. */
const dispatchLockWaitMs = 5 * 60_000;

async function createLock(lock: string): Promise<boolean> {
  let file: FileHandle;
  try {
    file = await retryTransient(() => open(lock, "wx", 0o600));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
  try {
    try {
      await file.writeFile(`${process.pid}\n`);
    } finally {
      await file.close();
    }
  } catch (error) {
    // Without its owner's id the lock would hold up every later caller.
    try {
      await retryTransient(() => rm(lock, { force: true }));
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        `Cannot write the lock ${lock}: ${error instanceof Error ? error.message : String(error)}. Remove that file, then retry.`,
      );
    }
    throw error;
  }
  return true;
}

/** The recorded owner if its process is gone; null while it may still work. */
async function deadOwner(lock: string): Promise<number | null> {
  try {
    const content = await retryTransient(() => readFile(lock, "utf8"));
    // The owner writes its id just after it creates the file.
    if (!/^[1-9]\d*\n$/.test(content)) return null;
    const pid = Number(content);
    return processExists(pid) ? null : pid;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** A resumed supervisor may reclaim locks left by that same, dead supervisor. */
export async function recoverSupervisorLocks(
  root: string,
  pid: number,
): Promise<void> {
  if (processExists(pid)) return;
  const directory = join(root, ".fenrir", "runs");
  const state = join(directory, ".state.lock");
  for (const [owner, target, recursive] of [
    [join(state, "owner"), state, true],
    [
      join(directory, ".dispatch.lock"),
      join(directory, ".dispatch.lock"),
      false,
    ],
  ] as const) {
    if ((await deadOwner(owner)) !== pid || (await deadOwner(owner)) !== pid)
      continue;
    await retryTransient(() => rm(target, { recursive, force: true }));
  }
}

/**
 * Serializes worktree preparation, which may take long, without holding the
 * state lock. Inside it, take withRunLock for state access; never take this
 * lock while holding the state lock.
 */
export async function withDispatchLock<T>(
  root: string,
  operation: () => Promise<T>,
  options: { waitMs?: number } = {},
): Promise<T> {
  const directory = join(root, ".fenrir", "runs");
  await mkdir(directory, { recursive: true });
  const lock = join(directory, ".dispatch.lock");
  const deadline = performance.now() + (options.waitMs ?? dispatchLockWaitMs);
  while (!(await createLock(lock))) {
    const pid = await deadOwner(lock);
    // Read twice: the first owner may have released the lock and then exited.
    if (pid !== null && (await deadOwner(lock)) === pid)
      throw new Error(
        `Worktree preparation is locked at ${lock}, but its owner (process ${pid}) has stopped. Remove that file, then retry.`,
      );
    if (performance.now() >= deadline)
      throw new Error(
        `Worktree preparation is locked at ${lock} by another dispatch or host start. Retry, or remove that file if its owner has stopped.`,
      );
    await setTimeout(50);
  }
  try {
    return await operation();
  } finally {
    await retryTransient(() => rm(lock, { force: true }));
  }
}

export async function currentRun(root: string): Promise<string | null> {
  for (const file of [
    join(root, ".fenrir", "runs", ".current-run"),
    join(root, ".fenrir", "current-run"),
  ]) {
    try {
      return validateId((await readReplaced(file)).trim());
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  return null;
}

export async function writeCurrentRun(root: string, id: string): Promise<void> {
  validateId(id);
  const directory = join(root, ".fenrir", "runs");
  await mkdir(directory, { recursive: true });
  await atomicWrite(join(directory, ".current-run"), `${id}\n`);
}

/** True when the run has no `run.json` yet (for example only host records). */
export function isMissingRun(error: unknown): boolean {
  return (
    (error as Error & { cause?: NodeJS.ErrnoException }).cause?.code ===
    "ENOENT"
  );
}

export async function readRun(root: string, id: string): Promise<RunRecord> {
  const file = join(runDirectory(root, id), "run.json");
  try {
    const run = runSchema.parse(JSON.parse(await readReplaced(file)));
    if (run.id !== id) throw new Error("Run id does not match its directory.");
    return run;
  } catch (error) {
    throw new Error(
      `Cannot read run "${id}" at ${file}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
}

/**
 * A run directory may hold only host records (`fenrir task`, `fenrir mark`)
 * before its first dispatch writes run.json. Code that walks runs reads them
 * through here, so such a run counts as a run without agents.
 */
export async function readRunOrEmpty(
  root: string,
  id: string,
): Promise<RunRecord> {
  return readRun(root, id).catch((error: unknown) => {
    if (!isMissingRun(error)) throw error;
    return { id, agents: [] };
  });
}

/** Call while holding withRunLock; readers always see a complete JSON file. */
export async function writeRun(root: string, run: RunRecord): Promise<void> {
  const directory = runDirectory(root, run.id);
  await mkdir(directory, { recursive: true });
  // The launch journal exists only until a monitor claims it or the attempt ends.
  // Enforce this in every writer, including failed starts and watch recovery.
  const agents = run.agents.map((agent) => {
    if (agent.status === "running" && !agent.monitor_pid) return agent;
    const { pending_dispatch: _pending, ...record } = agent;
    return record;
  });
  await atomicWrite(
    join(directory, "run.json"),
    `${JSON.stringify(runSchema.parse({ ...run, agents }), null, 2)}\n`,
  );
}

export async function updateAgent(
  root: string,
  runId: string,
  name: string,
  changes: Partial<AgentRecord>,
): Promise<void> {
  await withRunLock(root, async () => {
    const run = await readRun(root, runId);
    const agent = run.agents.find((entry) => entry.name === name);
    if (!agent) throw new Error(`Unknown agent "${name}" in run "${runId}".`);
    Object.assign(agent, changes);
    await writeRun(root, run);
  });
}

export function projectFile(root: string, path: string): string {
  const file = resolve(root, path);
  if (!isInside(root, file)) {
    throw new Error(`Expected a project-relative path: ${path}`);
  }
  return file;
}
