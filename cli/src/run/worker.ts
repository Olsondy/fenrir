import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { appendFile, writeFile } from "node:fs/promises";
import { finished } from "node:stream/promises";
import { getAdapter } from "../adapters/index.js";
import { resolveCommand } from "./command.js";
import type { AgentRecord } from "./store.js";
import { updateAgent } from "./store.js";

export interface WorkerTask {
  root: string;
  run: string;
  agent: AgentRecord;
  command: string[];
}

async function execute(task: WorkerTask): Promise<void> {
  const { root, run, agent, command } = task;
  const adapter = getAdapter(agent.kind);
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
    if (discovered && discovered !== sessionId) {
      sessionId = discovered;
      // Before startup is recorded, the first state write carries the id.
      if (!started) return;
      pending = pending.then(() =>
        updateAgent(root, run, agent.name, { session_id: discovered }),
      );
      // Keep a rejected state write observed until completion handles it.
      void pending.catch(() => child.kill());
    }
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
    if (!spawnError) {
      process.send?.({ ready: true });
      if (process.connected) process.disconnect();
    }
    const exitCode = await completion;
    await pending;
    log.end();
    await finished(log);
    if (logError) throw logError;
    const result = adapter.parseResult(exitCode, stdout || stderr);
    await writeFile(agent.final_message_file, result.finalMessage, {
      mode: 0o600,
    });
    await updateAgent(root, run, agent.name, {
      session_id: sessionId,
      status: result.ok ? "succeeded" : "failed",
      exit_code: exitCode,
      ended_at: new Date().toISOString(),
    });
    if (spawnError) throw spawnError;
  } finally {
    child.kill();
    log.destroy();
  }
}

process.once("message", (task: WorkerTask) => {
  void execute(task).catch(async (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    await appendFile(task.agent.log, `${message}\n`).catch(() => {});
    await updateAgent(task.root, task.run, task.agent.name, {
      status: "failed",
      ended_at: new Date().toISOString(),
    }).catch(() => {});
    if (process.connected) {
      process.send?.({ error: message });
      process.disconnect?.();
    }
    process.exitCode = 1;
  });
});
