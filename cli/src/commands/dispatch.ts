import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  appendFile,
  mkdir,
  readdir,
  readFile,
  realpath,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { getAdapter } from "../adapters/index.js";
import { loadConfig } from "../config/index.js";
import { appendEvent, readEvents } from "../events/log.js";
import { reduceTasks } from "../events/tasks.js";
import { isInside, isRelativeCommandPath, samePath } from "../run/paths.js";
import {
  type AgentRecord,
  atomicWrite,
  currentRun,
  git,
  projectFile,
  projectPaths,
  type RunRecord,
  readRunOrEmpty,
  runDirectory,
  updateAgent,
  validateId,
  withRunLock,
  writeRun,
} from "../run/store.js";
import type { WorkerTask } from "../run/worker.js";

export interface DispatchOptions {
  role: string;
  branch: string;
  promptFile: string;
  run?: string;
  resume?: string;
  task?: string;
}

async function ensureWorktree(root: string, branch: string): Promise<string> {
  await git("git", ["check-ref-format", "--branch", branch], { cwd: root });
  const target = projectFile(join(root, ".worktree"), branch);
  const { stdout } = await git(
    "git",
    ["worktree", "list", "--porcelain", "-z"],
    {
      cwd: root,
    },
  );
  const entries = stdout.split("\0\0").map((entry) => entry.split("\0"));
  const existing = entries.find(
    (entry) =>
      entry[0]?.startsWith("worktree ") &&
      samePath(entry[0].slice("worktree ".length), target),
  );
  if (existing) {
    if (!existing.includes(`branch refs/heads/${branch}`)) {
      throw new Error(`Worktree ${target} is not on branch "${branch}".`);
    }
    return target;
  }
  await mkdir(dirname(target), { recursive: true });
  if (!isInside(await realpath(root), await realpath(dirname(target)))) {
    throw new Error("Worktree path must stay inside the main checkout.");
  }
  const exists = await git(
    "git",
    ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`],
    { cwd: root },
  ).then(
    () => true,
    () => false,
  );
  await git(
    "git",
    [
      "worktree",
      "add",
      ...(exists ? [] : ["-b", branch]),
      target,
      ...(exists ? [branch] : ["HEAD"]),
    ],
    { cwd: root },
  );
  return target;
}

async function excludeRuns(commonDir: string): Promise<void> {
  const file = join(commonDir, "info", "exclude");
  await mkdir(dirname(file), { recursive: true });
  const content = await readFile(file, "utf8").catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return "";
      throw error;
    },
  );
  if (
    !content
      .split(/\r?\n/)
      .some((line) => [".fenrir/", "/.fenrir/"].includes(line))
  ) {
    await appendFile(
      file,
      `${content && !content.endsWith("\n") ? "\n" : ""}.fenrir/\n`,
    );
  }
}

async function startWorker(task: WorkerTask): Promise<void> {
  const source = import.meta.url.endsWith(".ts");
  const worker = fork(
    new URL(`../run/worker.${source ? "ts" : "js"}`, import.meta.url),
    [],
    {
      detached: true,
      windowsHide: true,
      cwd: task.root,
      execArgv: source ? ["--import", import.meta.resolve("tsx")] : [],
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    },
  );
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () =>
          reject(new Error("Agent monitor did not start within 10 seconds.")),
        10_000,
      );
      const cleanup = () => clearTimeout(timer);
      worker.once("error", (error) => {
        cleanup();
        reject(error);
      });
      worker.once("exit", (code) => {
        cleanup();
        reject(new Error(`Agent monitor exited before startup (${code}).`));
      });
      worker.once("message", (message: { ready?: boolean; error?: string }) => {
        cleanup();
        if (message.ready) resolve();
        else
          reject(new Error(message.error ?? "Agent monitor failed to start."));
      });
      worker.send(task, (error) => {
        if (error) {
          cleanup();
          reject(error);
        }
      });
    });
  } catch (error) {
    worker.kill();
    throw error;
  } finally {
    if (worker.connected) worker.disconnect();
    worker.unref();
  }
}

async function recordFailedStart(
  root: string,
  run: string,
  attempt: { agent: string; attempt: number },
): Promise<void> {
  const recorded = (await readEvents(root, run)).some(
    (event) =>
      event.type === "agent.exited" &&
      event.agent === attempt.agent &&
      event.attempt === attempt.attempt,
  );
  if (recorded) return;
  await appendEvent(root, run, {
    source: "cli",
    type: "agent.exited",
    ...attempt,
    status: "failed",
    exit_code: null,
    recovered: false,
  });
}

export async function dispatch(
  options: DispatchOptions,
  cwd = process.cwd(),
): Promise<string> {
  if (options.run) validateId(options.run);
  if (options.resume) validateId(options.resume);
  if (options.task) validateId(options.task, "task");
  const { root, commonDir } = await projectPaths(cwd);
  const config = await loadConfig(root);
  const role = Object.hasOwn(config.roles, options.role)
    ? config.roles[options.role]
    : undefined;
  if (!role)
    throw new Error(
      `Unknown role "${options.role}". Choose a role from .agents/fenrir.yaml.`,
    );
  const [instructions, prompt] = await Promise.all([
    readFile(projectFile(root, role.instructions), "utf8"),
    readFile(resolve(cwd, options.promptFile), "utf8"),
  ]);
  if (!prompt.trim()) throw new Error("Prompt file is empty. Provide a task.");
  const command = config.agents[role.kind].command;
  config.agents[role.kind].command = isRelativeCommandPath(command)
    ? resolve(root, command)
    : command;
  const adapter = getAdapter(role.kind, config);
  const task = await withRunLock(root, async (): Promise<WorkerTask> => {
    const id = options.run ?? (await currentRun(root)) ?? `run-${randomUUID()}`;
    const directory = runDirectory(root, id);
    const run: RunRecord = await readRunOrEmpty(root, id);
    const previous = options.resume
      ? run.agents.find((agent) => agent.name === options.resume)
      : undefined;
    if (options.resume && !previous)
      throw new Error(`Unknown agent "${options.resume}" in run "${id}".`);
    if (previous) {
      if (previous.status === "running")
        throw new Error(`Agent "${previous.name}" is still running.`);
      if (!previous.session_id)
        throw new Error(
          `Agent "${previous.name}" has no session id to resume.`,
        );
      if (previous.role !== options.role || previous.kind !== role.kind)
        throw new Error("Resume requires the original role and agent kind.");
      if (options.task && previous.task && options.task !== previous.task)
        throw new Error(
          `Agent "${previous.name}" works on task "${previous.task}"; a resume stays on its task.`,
        );
    }
    const taskId = options.task ?? previous?.task ?? null;
    if (
      taskId !== null &&
      !reduceTasks(await readEvents(root, id)).some(
        (entry) => entry.id === taskId,
      )
    )
      throw new Error(
        `Unknown task "${taskId}" in run "${id}". Add it with fenrir task add.`,
      );
    const worktree = projectFile(join(root, ".worktree"), options.branch);
    if (previous && previous.worktree !== worktree)
      throw new Error("Resume requires the original worktree branch.");
    const runs = await readdir(join(root, ".fenrir", "runs"), {
      withFileTypes: true,
    }).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
    for (const entry of runs.filter((entry) => entry.isDirectory())) {
      const other =
        entry.name === id ? run : await readRunOrEmpty(root, entry.name);
      if (
        other.agents.some(
          (agent) => agent.status === "running" && agent.worktree === worktree,
        )
      )
        throw new Error(
          `An agent is already running in ${worktree}. Wait for it to finish.`,
        );
    }
    if (!config.runs.track) await excludeRuns(commonDir);
    await ensureWorktree(root, options.branch);
    await mkdir(join(directory, "logs"), { recursive: true });
    await mkdir(join(directory, "messages"), { recursive: true });
    const name = previous?.name ?? `agent-${randomUUID()}`;
    const agent: AgentRecord = {
      name,
      role: options.role,
      kind: role.kind,
      session_id: previous?.session_id ?? null,
      pid: null,
      monitor_pid: null,
      worktree,
      log: join(directory, "logs", `${name}.log`),
      status: "running",
      exit_code: null,
      started_at: new Date().toISOString(),
      ended_at: null,
      reported_at: null,
      attempt: previous ? (previous.attempt ?? 1) + 1 : 1,
      task: taskId,
      final_message_file: join(
        directory,
        "messages",
        `${name}-${randomUUID()}.txt`,
      ),
    };
    const taskPrompt = `${instructions.trim()}\n\n${prompt}`;
    const adapterOptions = {
      launchArgs: role.launch_args,
      outputFile: agent.final_message_file,
    };
    const argv = previous?.session_id
      ? adapter.buildResume(previous.session_id, taskPrompt, adapterOptions)
      : adapter.buildCommand(taskPrompt, adapterOptions);
    if (previous) Object.assign(previous, agent);
    else run.agents.push(agent);
    await writeRun(root, run);
    await atomicWrite(join(root, ".fenrir", "current-run"), `${id}\n`);
    return { root, run: id, agent, command: argv };
  });
  const attempt = { agent: task.agent.name, attempt: task.agent.attempt ?? 1 };
  let dispatched = false;
  try {
    // Before the monitor starts, so the log shows dispatch before activity.
    await appendEvent(root, task.run, {
      source: "cli",
      type: "agent.dispatched",
      ...attempt,
      role: task.agent.role,
      kind: task.agent.kind,
      branch: options.branch,
      task: task.agent.task ?? null,
      resumed: Boolean(options.resume),
    });
    dispatched = true;
    await startWorker(task);
  } catch (error) {
    // Events before the published state, as in the monitor. A monitor that
    // received the task records its own exit before it reports the error;
    // record one only for a recorded dispatch whose monitor never got that far.
    const eventError = dispatched
      ? await recordFailedStart(root, task.run, attempt).then(
          () => undefined,
          (failure: unknown) => failure,
        )
      : undefined;
    await updateAgent(root, task.run, task.agent.name, {
      status: "failed",
      ended_at: new Date().toISOString(),
    });
    if (eventError !== undefined) {
      throw new AggregateError(
        [error, eventError],
        `${error instanceof Error ? error.message : String(error)} (the event log could not record the failed start)`,
      );
    }
    throw error;
  }
  return task.agent.name;
}
