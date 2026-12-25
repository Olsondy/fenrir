import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { appendFile, writeFile } from "node:fs/promises";
import { basename } from "node:path";
import { finished } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import type { StreamParser } from "../adapters/index.js";
import { getAdapter } from "../adapters/index.js";
import { homeEnvironment } from "../config/homes.js";
import { type AttemptRecorder, attemptRecorder } from "../events/attempt.js";
import { excerptOf } from "../events/excerpt.js";
import { appendEvent } from "../events/log.js";
import type { TokenUsage } from "../events/schema.js";
import { resolveCommand } from "./command.js";
import type { StartReport } from "./detached.js";
import { samePath } from "./paths.js";
import type { AgentRecord } from "./store.js";
import { readRun, updateOwnedAttempt, withRunLock, writeRun } from "./store.js";

export interface WorkerTask {
  root: string;
  run: string;
  agent: AgentRecord;
  command: string[];
  /** The prompt, sent on the agent's stdin and then closed; without it stdin is ignored. */
  stdin?: string;
  /** On a resumed attempt: what the vendor session already counted (earlier attempts' usage). */
  usageBaseline?: TokenUsage;
}

/** Startup acknowledgement must not end an agent after its supervisor exits. */
function report(report: StartReport): void {
  if (!process.connected) return;
  process.send?.(report, () => {
    if (process.connected) process.disconnect();
  });
}

/** The attempt's event recorder, writing to the run's event log. */
function recorder(task: WorkerTask): AttemptRecorder {
  return attemptRecorder(
    { agent: task.agent.name, attempt: task.agent.attempt ?? 1 },
    (event) => appendEvent(task.root, task.run, event),
  );
}

/**
 * Waits for event writes. The event log is for observation: a failed write
 * is noted once in the agent log and never fails the agent; run.json stays
 * the record of its state.
 */
async function drain(task: WorkerTask, events: AttemptRecorder) {
  const failure = await events.drain();
  if (!failure) return;
  await appendFile(
    task.agent.log,
    `fenrir: event log write failed; some events for this attempt may be missing: ${failure}\n`,
  ).catch(() => {
    // The agent log is the only place to report this; never block completion.
  });
}

/** Feeds complete stdout lines to the adapter's stream parser. */
function streamReader(parser: StreamParser, events: AttemptRecorder) {
  let partial = "";
  let broken = false;
  const parse = (line: string) => {
    if (broken || !line.trim()) return;
    try {
      const parsed = parser.parse(line.replace(/\r$/, ""));
      if (parsed.model !== undefined) events.model(parsed.model);
      for (const activity of parsed.activities) {
        events.activity({
          source: "agent",
          type: "agent.activity",
          ...events.id,
          ...activity,
        });
      }
      if (parsed.usage !== undefined) events.usage(parsed.usage);
    } catch {
      // A parser bug must not stop the agent; its raw output stays in the log.
      broken = true;
    }
  };
  return {
    write(chunk: string) {
      const lines = `${partial}${chunk}`.split("\n");
      partial = lines.pop() ?? "";
      for (const line of lines) parse(line);
    },
    end() {
      parse(partial);
      partial = "";
    },
  };
}

async function execute(
  task: WorkerTask,
  events: AttemptRecorder,
): Promise<void> {
  const { root, run, agent, command } = task;
  const update = async (changes: Partial<AgentRecord>): Promise<void> => {
    if (!(await updateOwnedAttempt(root, run, agent, process.pid, changes)))
      throw new Error(
        `Agent "${agent.name}" no longer belongs to this monitor.`,
      );
  };
  const adapter = getAdapter(agent.kind);
  const activity = streamReader(
    adapter.createStreamParser({ baseline: task.usageBaseline }),
    events,
  );
  const log = createWriteStream(agent.log, { flags: "a", mode: 0o600 });
  let stdout = "";
  let stderr = "";
  let sessionId = agent.session_id;
  let pending = Promise.resolve();
  let started = false;
  const [file = "", ...args] = await resolveCommand(command);
  const child = spawn(file, args, {
    cwd: agent.worktree,
    shell: false,
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
    ...(agent.home && agent.home_path
      ? { env: homeEnvironment(agent.kind, agent.home_path) }
      : {}),
  });
  // The prompt goes on stdin, which is then closed: an agent reading stdin
  // sees end of input. An agent that exits before reading it closes the pipe
  // (EPIPE); that is noted, never thrown, and the attempt records its real exit.
  child.stdin.on("error", (error: NodeJS.ErrnoException) => {
    log.write(
      `fenrir: could not write the prompt to the agent (${error.code ?? error.message}).\n`,
    );
  });
  child.stdin.end(task.stdin ?? "", "utf8");
  // Register completion before asynchronous state writes: even an instant exit
  // or ENOENT must be observed.
  const completion = new Promise<number | null>((resolve) => {
    child.on("error", (error) => {
      stderr += error.message;
      log.write(`${error.message}\n`);
    });
    child.on("close", resolve);
  });
  const startup = new Promise<Error | null>((resolve) => {
    child.once("spawn", () => resolve(null));
    child.once("error", resolve);
  });
  let logError: Error | undefined;
  log.on("error", (error) => {
    logError = error;
    child.kill();
  });
  child.stdout.pipe(log, { end: false });
  child.stderr.pipe(log, { end: false });
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    stdout += chunk;
    const discovered = sessionId ?? adapter.parseSessionId(stdout);
    if (discovered) events.session(discovered);
    // Before startup is recorded, the first state write carries the id.
    if (discovered && discovered !== sessionId && started) {
      pending = pending.then(() => update({ session_id: discovered }));
      // Keep a rejected state write observed until completion handles it.
      void pending.catch(() => child.kill());
    }
    if (discovered) sessionId = discovered;
    activity.write(chunk);
  });
  child.stderr.on("data", (chunk: string) => {
    stderr += chunk;
  });
  try {
    const spawnError = await startup;
    started = true;
    // One write publishes the pid, the monitor pid and any session id seen so
    // far, so readers never see a session id without the monitor that owns it.
    pending = update({
      pid: child.pid ?? null,
      monitor_pid: process.pid,
      session_id: sessionId,
    });
    await pending;
    if (sessionId) events.session(sessionId);
    if (!spawnError) {
      events.started(child.pid ?? null);
      report({ ready: true });
    }
    const exitCode = await completion;
    await pending;
    activity.end();
    log.end();
    await finished(log);
    if (logError) throw logError;
    const result = adapter.parseResult(exitCode, stdout || stderr);
    await writeFile(agent.final_message_file, result.finalMessage, {
      mode: 0o600,
    });
    const status = result.ok ? "succeeded" : "failed";
    // The event log is complete before run.json publishes the end, so a
    // watcher that sees the end records agent.reported after agent.exited.
    events.exited(status, exitCode, {
      file: basename(agent.final_message_file),
      ...excerptOf(result.finalMessage),
    });
    await drain(task, events);
    await update({
      session_id: sessionId,
      status,
      exit_code: exitCode,
      ended_at: new Date().toISOString(),
    });
    if (spawnError) throw spawnError;
  } finally {
    child.kill();
    log.destroy();
  }
}

export async function runWorker(task: WorkerTask): Promise<void> {
  const events = recorder(task);
  try {
    const owns = await withRunLock(task.root, async () => {
      const run = await readRun(task.root, task.run);
      const agent = run.agents.find((entry) => entry.name === task.agent.name);
      if (
        agent?.status !== "running" ||
        agent.monitor_pid ||
        (agent.attempt ?? 1) !== (task.agent.attempt ?? 1)
      )
        return false;
      agent.monitor_pid = process.pid;
      // The same write drops pending_dispatch; recovery now follows this monitor.
      await writeRun(task.root, run);
      return true;
    });
    if (owns) await execute(task, events);
    else report({ ready: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await appendFile(task.agent.log, `${message}\n`).catch(() => {});
    await updateOwnedAttempt(
      task.root,
      task.run,
      task.agent,
      process.pid,
      { status: "failed", ended_at: new Date().toISOString() },
      async () => {
        events.exited("failed", null);
        await drain(task, events);
      },
    );
    throw error;
  }
}

if (
  process.argv[1] &&
  samePath(fileURLToPath(import.meta.url), process.argv[1])
) {
  process.once("message", (task: WorkerTask) => {
    void runWorker(task).catch((error: unknown) => {
      report({ error: error instanceof Error ? error.message : String(error) });
      process.exitCode = 1;
    });
  });
}
