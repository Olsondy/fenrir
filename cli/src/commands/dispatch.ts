import { randomUUID } from "node:crypto";
import {
  mkdir,
  readdir,
  readFile,
  realpath,
  writeFile,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { getAdapter } from "../adapters/index.js";
import { configuredEffort, loadConfig } from "../config/index.js";
import { readRoleInstructions } from "../config/roles.js";
import { excerptOf } from "../events/excerpt.js";
import { appendEvent, readEvents } from "../events/log.js";
import type { NewEvent } from "../events/schema.js";
import { reduceTasks } from "../events/tasks.js";
import { usageBaseline } from "../events/usage.js";
import { isFinished, readHost } from "../host/state.js";
import { startDetached } from "../run/detached.js";
import { isInside, isRelativeCommandPath, samePath } from "../run/paths.js";
import { reviewInputs, validateDiffBase } from "../run/review-inputs.js";
import { selectRun } from "../run/select.js";
import {
  type AgentRecord,
  git,
  isValidId,
  projectFile,
  projectPaths,
  type RunRecord,
  readRunOrEmpty,
  runDirectory,
  updateAgent,
  validateId,
  withDispatchLock,
  withRunLock,
  writeCurrentRun,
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
  /** A base to diff against: status, commits and diff are appended to the prompt. */
  attachDiff?: string;
}

type Sent = NonNullable<
  Extract<NewEvent, { type: "agent.dispatched" }>["sent"]
>;

interface Prepared extends WorkerTask {
  sent: Sent;
}

/** Checks the branch name and returns its worktree path. Needs no lock. */
export async function validateBranch(
  root: string,
  branch: string,
): Promise<string> {
  const worktree = projectFile(join(root, ".worktree"), branch);
  await git("git", ["check-ref-format", "--branch", branch], { cwd: root });
  return worktree;
}

/**
 * Creates or reuses the worktree of a branch that validateBranch accepted.
 * Call while holding withDispatchLock, and never while holding withRunLock:
 * a checkout can take longer than other processes wait for the state.
 */
export async function ensureWorktree(
  root: string,
  branch: string,
): Promise<string> {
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

async function startWorker(task: WorkerTask): Promise<void> {
  const extension = import.meta.url.endsWith(".ts") ? "ts" : "js";
  await startDetached(
    new URL(`../run/worker.${extension}`, import.meta.url),
    task,
    { cwd: task.root, label: "Agent monitor" },
  );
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

/** Only the plan partner works before the user has signed off the plan. */
async function requireSignOff(
  root: string,
  id: string,
  role: string,
  planPartner: string,
): Promise<void> {
  if (role === planPartner || !(await readHost(root, id))) return;
  const signedOff = (await readEvents(root, id)).some(
    (event) => event.type === "phase.marked" && event.phase === "build",
  );
  if (!signedOff)
    throw new Error(
      `Run "${id}" is not in the build phase. Get the user's sign-off, then run fenrir mark --run ${id} build.`,
    );
}

/** Reads the run and checks that it allows this dispatch. Call while holding withRunLock. */
async function readDispatchState(
  root: string,
  id: string,
  options: DispatchOptions,
  kind: AgentRecord["kind"],
  worktree: string,
): Promise<{
  run: RunRecord;
  previous: AgentRecord | undefined;
  taskId: string | null;
}> {
  const run = await readRunOrEmpty(root, id);
  const previous = options.resume
    ? run.agents.find((agent) => agent.name === options.resume)
    : undefined;
  if (options.resume && !previous)
    throw new Error(`Unknown agent "${options.resume}" in run "${id}".`);
  if (previous) {
    if (previous.status === "running")
      throw new Error(`Agent "${previous.name}" is still running.`);
    if (!previous.session_id)
      throw new Error(`Agent "${previous.name}" has no session id to resume.`);
    if (previous.role !== options.role || previous.kind !== kind)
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
  if (previous && previous.worktree !== worktree)
    throw new Error("Resume requires the original worktree branch.");
  await requireFreeBranch(root, id, options.branch);
  return { run, previous, taskId };
}

/**
 * Refuses a branch whose worktree belongs to the open host of another run, or
 * in which an agent of any run works. Call while holding withRunLock.
 */
export async function requireFreeBranch(
  root: string,
  run: string,
  branch: string,
): Promise<void> {
  const worktree = projectFile(join(root, ".worktree"), branch);
  const runs = await readdir(join(root, ".fenrir", "runs"), {
    withFileTypes: true,
  }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  for (const { name } of runs.filter(
    (entry) => entry.isDirectory() && isValidId(entry.name),
  )) {
    const host = name === run ? null : await readHost(root, name);
    if (
      host &&
      !isFinished(host.state) &&
      samePath(join(root, ".worktree", host.branch), worktree)
    )
      throw new Error(
        `Run "${name}" has an open host on branch "${branch}". Choose another branch.`,
      );
    if (
      (await readRunOrEmpty(root, name)).agents.some(
        (agent) =>
          agent.status === "running" && samePath(agent.worktree, worktree),
      )
    )
      throw new Error(
        `An agent is already running in ${worktree}. Wait for it to finish.`,
      );
  }
}

export async function dispatch(
  options: DispatchOptions,
  cwd = process.cwd(),
): Promise<string> {
  if (options.resume) validateId(options.resume);
  if (options.task) validateId(options.task, "task");
  const { root } = await projectPaths(cwd);
  const id = selectRun(root, options.run);
  const config = await loadConfig(root);
  const role = Object.hasOwn(config.roles, options.role)
    ? config.roles[options.role]
    : undefined;
  if (!role)
    throw new Error(
      `Unknown role "${options.role}". Choose a role from .fenrir/config.yaml.`,
    );
  await requireSignOff(root, id, options.role, config.plan_partner);
  const [instructions, prompt] = await Promise.all([
    readRoleInstructions(root, role),
    readFile(resolve(cwd, options.promptFile), "utf8"),
  ]);
  if (!prompt.trim()) throw new Error("Prompt file is empty. Provide a task.");
  // Checked before any state is written: a bad base leaves no agent record.
  if (options.attachDiff !== undefined)
    await validateDiffBase(root, options.attachDiff);
  const command = config.agents[role.kind].command;
  config.agents[role.kind].command = isRelativeCommandPath(command)
    ? resolve(root, command)
    : command;
  const adapter = getAdapter(role.kind, config);
  const worktree = await validateBranch(root, options.branch);
  const readState = async () => {
    // Again under the lock: `fenrir host start` may have taken the run meanwhile.
    await requireSignOff(root, id, options.role, config.plan_partner);
    return readDispatchState(root, id, options, role.kind, worktree);
  };
  const record = async (attached: string): Promise<Prepared> => {
    const directory = runDirectory(root, id);
    const { run, previous, taskId } = await readState();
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
      model: role.model ?? null,
      effort: configuredEffort(role.kind, role) ?? null,
      final_message_file: join(
        directory,
        "messages",
        `${name}-${randomUUID()}.txt`,
      ),
    };
    const head = `${instructions.trim()}\n\n`;
    const taskPrompt = `${head}${prompt}${attached}`;
    // Kept as sent: the prompt file may be rewritten or lie outside the project.
    const sent: Sent = {
      file: `${name}-${agent.attempt}.sent.txt`,
      ...excerptOf(prompt),
      start: head.length,
      end: head.length + prompt.length,
    };
    await writeFile(join(directory, "messages", sent.file), taskPrompt, {
      mode: 0o600,
    });
    const adapterOptions = {
      launchArgs: role.launch_args,
      ...(role.model === undefined ? {} : { model: role.model }),
      ...(role.effort === undefined ? {} : { effort: role.effort }),
      outputFile: agent.final_message_file,
    };
    // The prompt goes on stdin: argv stays short whatever the prompt's size.
    const invocation = previous?.session_id
      ? adapter.buildResumeInvocation(
          previous.session_id,
          taskPrompt,
          adapterOptions,
        )
      : adapter.buildInvocation(taskPrompt, adapterOptions);
    if (previous) Object.assign(previous, agent);
    else run.agents.push(agent);
    await writeRun(root, run);
    await writeCurrentRun(root, id);
    // The resumed vendor session reports some totals including earlier attempts.
    // Usage is observation: an unreadable event log only loses the baseline.
    const baseline = previous
      ? usageBaseline(
          await readEvents(root, id).catch(() => []),
          name,
          agent.attempt ?? 1,
        )
      : undefined;
    return {
      root,
      run: id,
      agent,
      command: invocation.argv,
      stdin: invocation.stdin,
      sent,
      ...(baseline ? { usageBaseline: baseline } : {}),
    };
  };
  const prepared = await withDispatchLock(root, async () => {
    await withRunLock(root, readState);
    // Git may take long here, so other processes must be able to use the state.
    await ensureWorktree(root, options.branch);
    const attached =
      options.attachDiff === undefined
        ? ""
        : `\n\n${await reviewInputs(worktree, options.attachDiff)}`;
    // The state may have changed meanwhile: `record` reads and checks it again.
    return withRunLock(root, () => record(attached));
  });
  const { sent, ...task } = prepared;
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
      ...(task.agent.model ? { model: task.agent.model } : {}),
      ...(task.agent.effort ? { effort: task.agent.effort } : {}),
      sent,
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
