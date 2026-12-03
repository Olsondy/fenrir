import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { appendFile, writeFile } from "node:fs/promises";
import { finished } from "node:stream/promises";
import type { ActivityParser } from "../adapters/index.js";
import { getAdapter } from "../adapters/index.js";
import { appendEvent } from "../events/log.js";
import type { NewEvent } from "../events/schema.js";
import { resolveCommand } from "./command.js";
import type { AgentRecord } from "./store.js";
import { updateAgent } from "./store.js";

export interface WorkerTask {
  root: string;
  run: string;
  agent: AgentRecord;
  command: string[];
}

/**
 * Event writes from the monitor, in arrival order. The event log is for
 * observation: a failed write is reported once in the agent log and never
 * stops the agent. run.json stays the record of the agent's state.
 */
function eventQueue(task: WorkerTask) {
  const attempt = { agent: task.agent.name, attempt: task.agent.attempt ?? 1 };
  let queue = Promise.resolve();
  let failure: string | undefined;
  let exited = false;
  // Activity that arrives before the start record waits for it.
  let held: NewEvent[] | undefined = [];
  const append = (event: NewEvent) => {
    queue = queue.then(() =>
      appendEvent(task.root, task.run, event).catch((error: unknown) => {
        failure ??= error instanceof Error ? error.message : String(error);
      }),
    );
  };
  const session = (id: string) =>
    append({
      source: "cli",
      type: "agent.session",
      ...attempt,
      session_id: id,
    });
  const push = (event: NewEvent) => {
    if (held && event.source === "agent") held.push(event);
    else append(event);
  };
  return {
    attempt,
    push,
    session,
    /** Start record, then the session if known, then held activity. */
    started(pid: number | null, sessionId: string | null) {
      append({ source: "cli", type: "agent.started", ...attempt, pid });
      if (sessionId) session(sessionId);
      for (const event of held ?? []) append(event);
      held = undefined;
    },
    exited(status: "succeeded" | "failed", exitCode: number | null) {
      if (exited) return;
      exited = true;
      for (const event of held ?? []) append(event);
      held = undefined;
      append({
        source: "cli",
        type: "agent.exited",
        ...attempt,
        status,
        exit_code: exitCode,
        recovered: false,
      });
    },
    async drain() {
      await queue;
      if (failure) {
        await appendFile(
          task.agent.log,
          `fenrir: event log write failed; later events for this attempt may be missing: ${failure}\n`,
        );
        failure = undefined;
      }
    },
  };
}

type Events = ReturnType<typeof eventQueue>;

/** Feeds complete stdout lines to the adapter's activity parser. */
function activityReader(parser: ActivityParser, events: Events) {
  let partial = "";
  let broken = false;
  const parse = (line: string) => {
    if (broken || !line.trim()) return;
    try {
      for (const activity of parser.parse(line.replace(/\r$/, ""))) {
        events.push({
          source: "agent",
          type: "agent.activity",
          ...events.attempt,
          ...activity,
        });
      }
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

async function execute(task: WorkerTask, events: Events): Promise<void> {
  const { root, run, agent, command } = task;
  const adapter = getAdapter(agent.kind);
  const activity = activityReader(adapter.createActivityParser(), events);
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
    stdio: ["ignore", "pipe", "pipe"],
  });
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
    // Before startup is recorded, the first state write carries the id.
    if (discovered && discovered !== sessionId && started) {
      events.session(discovered);
      pending = pending.then(() =>
        updateAgent(root, run, agent.name, { session_id: discovered }),
      );
      // Keep a rejected state write observed until completion handles it.
      void pending.catch(() => child.kill());
    }
    if (discovered) sessionId = discovered;
    // After the session record, so the log never shows activity first.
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
    pending = updateAgent(root, run, agent.name, {
      pid: child.pid ?? null,
      monitor_pid: process.pid,
      session_id: sessionId,
    });
    await pending;
    events.started(child.pid ?? null, sessionId);
    if (!spawnError) {
      process.send?.({ ready: true });
      if (process.connected) process.disconnect();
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
    await updateAgent(root, run, agent.name, {
      session_id: sessionId,
      status,
      exit_code: exitCode,
      ended_at: new Date().toISOString(),
    });
    events.exited(status, exitCode);
    await events.drain();
    if (spawnError) throw spawnError;
  } finally {
    child.kill();
    log.destroy();
  }
}

process.once("message", (task: WorkerTask) => {
  const events = eventQueue(task);
  void execute(task, events).catch(async (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    await appendFile(task.agent.log, `${message}\n`).catch(() => {});
    await updateAgent(task.root, task.run, task.agent.name, {
      status: "failed",
      ended_at: new Date().toISOString(),
    }).catch(() => {});
    events.exited("failed", null);
    await events.drain().catch(() => {});
    if (process.connected) {
      process.send?.({ error: message });
      process.disconnect?.();
    }
    process.exitCode = 1;
  });
});
