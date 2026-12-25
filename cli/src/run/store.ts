import { type ExecFileOptions, execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  link,
  lstat,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout } from "node:timers/promises";
import { promisify } from "node:util";
import { z } from "zod";
import { homeNameSchema } from "../config/homes.js";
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
  home: homeNameSchema.nullable().optional(),
  home_path: z.string().refine(isAbsolute).nullable().optional(),
  provider: z.string().nullable().optional(),
  /** Durable queue identity and launch data for a supervisor interrupted before monitor startup. */
  queue_id: z.string().optional(),
  pending_dispatch: z
    .object({
      command: z.array(z.string()),
      stdin: z.string().optional(),
      usageBaseline: tokenUsageSchema.optional(),
      branch: z.string(),
      resumed: z.boolean(),
      new_session: z.enum(["provider", "home", "requested"]).optional(),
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
  home_path: true,
  provider: true,
  queue_id: true,
  pending_dispatch: true,
});

export function agentSummary(
  agent: AgentRecord,
): z.infer<typeof agentSummarySchema> {
  const {
    home_path: _homePath,
    provider: _provider,
    queue_id: _queue,
    pending_dispatch: _pending,
    ...summary
  } = agent;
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
    await retryTransient(() => rm(temporary, { force: true }));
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
    if (await createLock(lock)) break;
    await recoverDeadLock(lock);
    checkDeadline();
    await setTimeout(
      Math.min(
        20,
        Math.min(deadline, options.deadline ?? Infinity) - performance.now(),
      ),
    );
  }
  try {
    return await operation();
  } finally {
    await retryTransient(() => rm(lock, { force: true }));
  }
}

/** Far above any normal checkout: the owner may be creating a large worktree. */
const dispatchLockWaitMs = 5 * 60_000;

/**
 * Publishes a complete owner in one no-replace operation; false when the lock
 * is taken. Both NTFS and POSIX support hard links; rename would replace a
 * competing file lock.
 */
async function publishOwner(
  temporary: string,
  lock: string,
  token: string,
): Promise<boolean> {
  await writeFile(temporary, `${process.pid}\n${token}\n`, { mode: 0o600 });
  try {
    await retryTransient(() => link(temporary, lock));
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
}

export async function createLock(
  lock: string,
  options: { immutable?: boolean } = {},
): Promise<boolean> {
  const token = randomUUID();
  const temporary = `${lock}.${token}.tmp`;
  const [published] = await Promise.allSettled([
    publishOwner(temporary, lock, token),
  ]);
  try {
    await retryTransient(() => rm(temporary, { force: true }));
  } catch (cleanupError) {
    // A caller that never received the lock must not strand its own live PID.
    // Recovery claims stay immutable even on failure: another reclaimer may
    // already have read this claim and be preparing to succeed it after death.
    if (
      published.status === "fulfilled" &&
      published.value &&
      !options.immutable
    ) {
      try {
        await retryTransient(() => rm(lock, { force: true }));
      } catch (releaseError) {
        throw new AggregateError(
          [cleanupError, releaseError],
          `Cannot clean up the unpublished lock ${lock}.`,
        );
      }
    }
    throw cleanupError;
  }
  if (published.status === "rejected") throw published.reason;
  return published.value;
}

interface LockOwner {
  pid: number;
  token: string;
  directory: boolean;
}

async function lockOwner(lock: string): Promise<LockOwner | null> {
  try {
    const info = await retryTransient(() => lstat(lock, { bigint: true }));
    const directory = info.isDirectory();
    const content = await retryTransient(() =>
      readFile(directory ? join(lock, "owner") : lock, "utf8"),
    );
    const match = /^([1-9]\d*)\n(?:([a-f0-9-]{36})\n)?$/.exec(content);
    if (!match) return null;
    const pid = Number(match[1]);
    if (!Number.isSafeInteger(pid)) return null;
    return {
      pid,
      token:
        match[2] ?? `legacy-${pid}-${info.dev}-${info.ino}-${info.birthtimeNs}`,
      directory,
    };
  } catch (error) {
    if (
      ["ENOENT", "ENOTDIR"].includes(
        (error as NodeJS.ErrnoException).code ?? "",
      )
    )
      return null;
    throw error;
  }
}

/**
 * Elect one reclaimer per dead owner. Claims are immutable: deleting a claim
 * would let a delayed reclaimer unlink a subsequent live owner's lock after
 * its final owner check. A killed reclaimer is succeeded through its own token,
 * so it cannot strand recovery. Only recovery leaves these small records.
 */
export async function recoverDeadLock(
  lock: string,
  pid?: number,
): Promise<void> {
  const owner = await lockOwner(lock);
  if (
    !owner ||
    (pid !== undefined && owner.pid !== pid) ||
    processExists(owner.pid)
  )
    return;
  let token = owner.token;
  for (;;) {
    if ((await lockOwner(lock))?.token !== owner.token) return;
    const claim = `${lock}.recovery-${token}`;
    if (await createLock(claim, { immutable: true })) {
      if (
        (await lockOwner(lock))?.token === owner.token &&
        !processExists(owner.pid)
      ) {
        if (owner.directory) {
          // Retire a legacy directory atomically before recursive cleanup;
          // killing recovery must not leave its public path without an owner.
          const retired = `${lock}.retired-${owner.token}`;
          await retryTransient(() => rename(lock, retired));
          await retryTransient(() =>
            rm(retired, { recursive: true, force: true }),
          );
        } else await retryTransient(() => rm(lock, { force: true }));
      }
      return;
    }
    const reclaimer = await lockOwner(claim);
    if (!reclaimer || processExists(reclaimer.pid)) return;
    token = reclaimer.token;
  }
}

/** A resumed supervisor may reclaim locks left by that same, dead supervisor. */
export async function recoverSupervisorLocks(
  root: string,
  pid: number,
): Promise<void> {
  if (processExists(pid)) return;
  const directory = join(root, ".fenrir", "runs");
  for (const name of [".state.lock", ".dispatch.lock"])
    await recoverDeadLock(join(directory, name), pid);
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
    await recoverDeadLock(lock);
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

/** Check attempt ownership under the same lock as its events and state write. */
export async function updateOwnedAttempt(
  root: string,
  runId: string,
  expected: Pick<AgentRecord, "name" | "attempt">,
  monitorPid: number | null,
  changes: Partial<AgentRecord>,
  beforeWrite?: () => Promise<void>,
): Promise<boolean> {
  return withRunLock(root, async () => {
    const run = await readRun(root, runId);
    const agent = run.agents.find((entry) => entry.name === expected.name);
    if (
      agent?.status !== "running" ||
      (agent.attempt ?? 1) !== (expected.attempt ?? 1) ||
      (agent.monitor_pid != null && agent.monitor_pid !== monitorPid)
    )
      return false;
    try {
      await beforeWrite?.();
    } finally {
      Object.assign(agent, changes);
      await writeRun(root, run);
    }
    return true;
  });
}

export function projectFile(root: string, path: string): string {
  const file = resolve(root, path);
  if (!isInside(root, file)) {
    throw new Error(`Expected a project-relative path: ${path}`);
  }
  return file;
}
