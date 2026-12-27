import { randomUUID } from "node:crypto";
import {
  mkdir,
  readdir,
  readFile,
  realpath,
  stat,
  writeFile,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { getAdapter } from "../adapters/index.js";
import {
  configuredEffort,
  HOME_FIELDS,
  homeLabel,
  loadConfig,
  providerInArgs,
  resolveHomePath,
  roleHome,
} from "../config/index.js";
import { readRoleInstructions } from "../config/roles.js";
import { excerptOf } from "../events/excerpt.js";
import { appendEvent, readEvents } from "../events/log.js";
import type { NewEvent } from "../events/schema.js";
import { reduceTasks } from "../events/tasks.js";
import { usageBaseline } from "../events/usage.js";
import { missingReworkAnswer, queueAfterReason } from "../host/rules.js";
import {
  type HostRecord,
  isFinished,
  readHost,
  supervisorAlive,
  turnAlive,
  writeHost,
} from "../host/state.js";
import { startDetached } from "../run/detached.js";
import { buildHandover } from "../run/handover.js";
import {
  branchesOverlap,
  isInside,
  isRelativeCommandPath,
  samePath,
} from "../run/paths.js";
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
  updateOwnedAttempt,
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
  newSession?: boolean;
  task?: string;
  /** A base to diff against: status, commits and diff are appended to the prompt. */
  attachDiff?: string;
  after?: string;
  from?: string;
}

interface QueueStart {
  id: string;
  supervisor: string;
}

type Dispatched = Extract<NewEvent, { type: "agent.dispatched" }>;
type Sent = NonNullable<Dispatched["sent"]>;
type NewSession = Dispatched["new_session"];

interface Prepared extends WorkerTask {
  sent: Sent;
  newSession?: NewSession;
  previousHome?: string | null;
}

async function newSessionReason(
  previous: AgentRecord | undefined,
  requested: boolean | undefined,
  provider: string | null,
): Promise<NewSession> {
  if (!previous) return undefined;
  if (requested) return "requested";
  if (previous.home_path) {
    try {
      if (!(await stat(previous.home_path)).isDirectory()) return "home";
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") return "home";
      throw new Error(
        `Cannot check directory "${previous.home ?? "unknown"}" (${code ?? "unknown error"}).`,
      );
    }
  }
  if (previous.provider !== undefined && previous.provider !== provider)
    return "provider";
  return undefined;
}

function reportNewSession(prepared: Prepared): void {
  if (!prepared.newSession) return;
  const reason =
    prepared.newSession === "requested"
      ? "requested with --new-session"
      : prepared.newSession === "home"
        ? `directory "${prepared.previousHome ?? "unknown"}" is no longer available`
        : "the provider changed";
  process.stderr.write(
    `Started a new session for ${prepared.agent.name}: ${reason}.\n`,
  );
}

/** Checks the branch name and returns its worktree path. Needs no lock. */
export async function validateBranch(
  root: string,
  branch: string,
): Promise<string> {
  const worktree = projectFile(join(root, ".worktree"), branch);
  await git("git", ["check-ref-format", "--branch", branch], {
    cwd: root,
  }).catch((error: unknown) => {
    throw new Error(
      `"${branch}" is not a valid branch name. Choose a branch such as feat/x-1.`,
      { cause: error },
    );
  });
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
  from = "HEAD",
): Promise<string> {
  const target = projectFile(join(root, ".worktree"), branch);
  if (await existingWorktree(root, branch)) return target;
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
      ...(exists ? [branch] : [from]),
    ],
    { cwd: root },
  );
  return target;
}

/** Checks an existing worktree without creating or checking out anything. */
async function existingWorktree(
  root: string,
  branch: string,
): Promise<boolean> {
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
    return true;
  }
  const occupied = entries.find((entry) =>
    entry.includes(`branch refs/heads/${branch}`),
  );
  if (occupied)
    throw new Error(
      `Branch "${branch}" is already checked out at ${occupied[0]?.slice("worktree ".length)}.`,
    );
  return false;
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

/** Only the plan partner can dispatch before a managed run enters build. */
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
      `Run "${id}" is not in the build phase. Run fenrir mark --run ${id} build after any required sign-off.`,
    );
}

/** Reads the run and checks that it allows this dispatch. Call while holding withRunLock. */
async function readDispatchState(
  root: string,
  id: string,
  options: DispatchOptions,
  kind: AgentRecord["kind"],
  worktree: string,
  queued?: QueueStart,
): Promise<{
  run: RunRecord;
  previous: AgentRecord | undefined;
  taskId: string | null;
  subTicket: boolean;
  host: HostRecord | null;
  running: AgentRecord[];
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
    if (!previous.session_id && !options.newSession)
      throw new Error(`Agent "${previous.name}" has no session id to resume.`);
    if (previous.role !== options.role || previous.kind !== kind)
      throw new Error("Resume requires the original role and agent kind.");
    if (options.task && previous.task && options.task !== previous.task)
      throw new Error(
        `Agent "${previous.name}" works on task "${previous.task}"; a resume stays on its task.`,
      );
  }
  const taskId = options.task ?? previous?.task ?? null;
  const events =
    taskId !== null || options.after !== undefined
      ? await readEvents(root, id)
      : [];
  const tasks = reduceTasks(events);
  const task = tasks.find((entry) => entry.id === taskId);
  if (taskId !== null && !task)
    throw new Error(
      `Unknown task "${taskId}" in run "${id}". Add it with fenrir task add.`,
    );
  if (previous && !samePath(previous.worktree, worktree))
    throw new Error("Resume requires the original worktree branch.");
  const host = await readHost(root, id);
  if (task?.branch && task.branch !== options.branch)
    throw new Error(
      `Task "${task.id}" uses branch "${task.branch}". Dispatch with --branch ${task.branch}.`,
    );
  if (
    taskId &&
    run.agents.some(
      (agent) => agent.task === taskId && agent.status === "running",
    )
  )
    throw new Error(
      `Task "${taskId}" already has a running agent. Wait for it to finish.`,
    );
  if (taskId !== null) {
    const reason = missingReworkAnswer(host, events, taskId);
    if (reason) throw new Error(reason);
  }
  if (
    host?.turn_news &&
    !turnAlive(host) &&
    !(host.supervisor !== null && (await supervisorAlive(root, id)))
  )
    host.turn_news = null;
  if (options.after !== undefined) {
    if (tasks.some((entry) => entry.branch !== null))
      throw new Error(
        "Dispatch without --after: sub-tickets wait for a free slot by themselves.",
      );
    if (!host || isFinished(host.state))
      throw new Error(
        "--after requires an open managed host. Dispatch after the previous agent has exited.",
      );
    if (!taskId)
      throw new Error(
        "--task is required with --after (or resume an agent with a task).",
      );
    const reason = queueAfterReason(
      host,
      run.agents,
      { ...options, task: taskId, after: options.after },
      worktree,
    );
    if (reason) throw new Error(reason);
  } else if (queued) {
    if (
      !host ||
      isFinished(host.state) ||
      host.stop !== null ||
      host.supervisor !== queued.supervisor ||
      !host.queue.some((entry) => entry.id === queued.id)
    )
      throw new Error(
        "The queued card is no longer available to this supervisor.",
      );
  } else if (
    host?.queue.some(
      (entry) =>
        entry.task === taskId ||
        (options.resume && entry.resume === options.resume),
    )
  ) {
    throw new Error("This task or agent is already queued. Wait for its turn.");
  }
  await requireFreeBranch(
    root,
    id,
    options.branch,
    options.after !== undefined,
  );
  if (host?.stop !== null && host?.stop !== undefined)
    throw new Error(
      "The host is stopping. Start another run before dispatching.",
    );
  return {
    run,
    previous,
    taskId,
    subTicket: task?.branch != null,
    host,
    running: run.agents.filter(
      (agent) =>
        agent.status === "running" &&
        tasks.some((entry) => entry.id === agent.task && entry.branch !== null),
    ),
  };
}

/**
 * Refuses a branch whose worktree belongs to the open host of another run, or
 * in which an agent of any run works. Call while holding withRunLock.
 */
export async function requireFreeBranch(
  root: string,
  run: string,
  branch: string,
  allowOwnAgent = false,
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
    if (host && !isFinished(host.state)) {
      const conflict = reduceTasks(await readEvents(root, name)).find(
        (task) =>
          task.branch !== null &&
          task.status !== "dropped" &&
          branchesOverlap(task.branch, branch),
      );
      if (conflict)
        throw new Error(
          `Run "${name}" owns sub-ticket ${conflict.id} on branch "${branch}". Choose another branch.`,
        );
    }
    if (host && !isFinished(host.state) && branchesOverlap(host.branch, branch))
      throw new Error(
        `Run "${name}" has an open host on branch "${branch}". Choose another branch.`,
      );
    if (
      !(allowOwnAgent && name === run) &&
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
  queued?: QueueStart,
): Promise<string> {
  if (options.newSession && !options.resume)
    throw new Error("--new-session requires --resume.");
  if (options.from !== undefined && options.resume)
    throw new Error(
      "--from cannot be used with --resume. Resume the existing branch as it is.",
    );
  if (options.from?.startsWith("-"))
    throw new Error(
      "--from must name a commit ref and must not start with '-'.",
    );
  if (options.resume) validateId(options.resume);
  if (options.task) validateId(options.task, "task");
  if (options.after !== undefined) validateId(options.after, "task");
  const { root } = await projectPaths(cwd);
  const id = selectRun(root, options.run);
  if (options.from !== undefined)
    await git(
      "git",
      ["rev-parse", "--verify", "--end-of-options", `${options.from}^{commit}`],
      { cwd: root },
    ).catch(() => {
      throw new Error(
        `--from "${options.from}" is not a commit. Choose an existing commit ref.`,
      );
    });
  if (options.after !== undefined) {
    const host = await readHost(root, id);
    if (!host || isFinished(host.state))
      throw new Error(
        "--after requires an open managed host. Dispatch after the previous agent has exited.",
      );
  }
  const config = await loadConfig(root);
  const role = Object.hasOwn(config.roles, options.role)
    ? config.roles[options.role]
    : undefined;
  if (!role)
    throw new Error(
      `Unknown role "${options.role}". Choose a role from .fenrir/config.yaml.`,
    );
  const resolveRoleHome = async () => {
    const setting = roleHome(role);
    if (setting === undefined || role.kind === "agy") return undefined;
    const field = `roles.${options.role}.${HOME_FIELDS[role.kind]}`;
    const path = resolveHomePath(setting);
    if (path === null)
      throw new Error(
        `${field}: Not an absolute path on this system. Use a path that starts with ~/ or an absolute path.`,
      );
    const label = homeLabel(path);
    let directory = false;
    try {
      directory = (await stat(path)).isDirectory();
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      throw new Error(
        code === "ENOENT"
          ? `${field}: Directory "${label}" does not exist. Create it and log in there, or remove the field; see docs/cli.md.`
          : `${field}: Cannot access directory "${label}" (${code ?? "unknown error"}).`,
      );
    }
    if (!directory) throw new Error(`${field}: "${label}" is not a directory.`);
    return { home: label, home_path: path };
  };
  // First dispatches and requested new sessions validate before queue writes.
  const firstHome =
    !options.resume || options.newSession ? await resolveRoleHome() : undefined;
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
  const provider = providerInArgs(role.kind, role.launch_args);
  const worktree = await validateBranch(root, options.branch);
  const readState = async () => {
    // Again under the lock: `fenrir host start` may have taken the run meanwhile.
    await requireSignOff(root, id, options.role, config.plan_partner);
    return readDispatchState(root, id, options, role.kind, worktree, queued);
  };
  if (options.after !== undefined) {
    const after = options.after;
    return withDispatchLock(root, async () => {
      await existingWorktree(root, options.branch);
      return withRunLock(root, async () => {
        const { taskId } = await readState();
        if (!taskId) throw new Error("--task is required with --after.");
        const host = await readHost(root, id);
        if (!host) throw new Error("The managed host disappeared.");
        host.queue.push({
          id: randomUUID(),
          after,
          task: taskId,
          role: options.role,
          branch: options.branch,
          promptFile: resolve(cwd, options.promptFile),
          ...(options.resume === undefined ? {} : { resume: options.resume }),
          ...(options.newSession === undefined
            ? {}
            : { newSession: options.newSession }),
          ...(options.attachDiff === undefined
            ? {}
            : { attachDiff: options.attachDiff }),
          ...(options.from === undefined ? {} : { from: options.from }),
        });
        host.chain ??= after;
        await writeHost(root, host);
        return `Queued ${taskId} after ${options.after}.`;
      });
    });
  }
  const record = async (attached: string): Promise<Prepared> => {
    const directory = runDirectory(root, id);
    const { run, previous, taskId } = await readState();
    const newSession = await newSessionReason(
      previous,
      options.newSession,
      provider,
    );
    const home = newSession ? await resolveRoleHome() : firstHome;
    const previousHome = previous?.home;
    await mkdir(join(directory, "logs"), { recursive: true });
    await mkdir(join(directory, "messages"), { recursive: true });
    const name = previous?.name ?? `agent-${randomUUID()}`;
    const agent: AgentRecord = {
      name,
      role: options.role,
      kind: role.kind,
      session_id: newSession ? null : (previous?.session_id ?? null),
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
      ...(previous && !newSession
        ? {
            ...(previous.home === undefined ? {} : { home: previous.home }),
            ...(previous.home_path === undefined
              ? {}
              : { home_path: previous.home_path }),
          }
        : home),
      provider,
      final_message_file: join(
        directory,
        "messages",
        `${name}-${randomUUID()}.txt`,
      ),
    };
    const events = previous ? await readEvents(root, id).catch(() => []) : [];
    const handover =
      newSession && previous
        ? await buildHandover(directory, events, name, previous.attempt ?? 1)
        : "";
    const limits = adapter.limits?.(role.launch_args);
    const head = `${instructions.trim()}\n\n${limits ? `${limits}\n\n` : ""}${handover}`;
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
    const invocation =
      !newSession && previous?.session_id
        ? adapter.buildResumeInvocation(
            previous.session_id,
            taskPrompt,
            adapterOptions,
          )
        : adapter.buildInvocation(taskPrompt, adapterOptions);
    if (previous) {
      delete previous.queue_id;
      delete previous.pending_dispatch;
      if (newSession) {
        delete previous.home;
        delete previous.home_path;
      }
      Object.assign(previous, agent);
    } else run.agents.push(agent);
    // The resumed vendor session reports some totals including earlier attempts.
    // Usage is observation: an unreadable event log only loses the baseline.
    const baseline =
      previous && !newSession
        ? usageBaseline(events, name, agent.attempt ?? 1)
        : undefined;
    const prepared: Prepared = {
      root,
      run: id,
      agent,
      command: invocation.argv,
      stdin: invocation.stdin,
      sent,
      ...(newSession ? { newSession } : {}),
      ...(newSession && previousHome !== undefined ? { previousHome } : {}),
      ...(baseline ? { usageBaseline: baseline } : {}),
    };
    if (queued) {
      agent.queue_id = queued.id;
      agent.pending_dispatch = {
        command: invocation.argv,
        ...(invocation.stdin === undefined ? {} : { stdin: invocation.stdin }),
        ...(baseline ? { usageBaseline: baseline } : {}),
        sent,
        branch: options.branch,
        resumed: Boolean(options.resume) && !newSession,
        ...(newSession ? { new_session: newSession } : {}),
      };
      // A resume copied the record before its durable launch data was added.
      if (previous) Object.assign(previous, agent);
    }
    await writeRun(root, run);
    if (queued) {
      const host = await readHost(root, id);
      if (!host) throw new Error("The managed host disappeared.");
      const entry = host.queue.find((entry) => entry.id === queued.id);
      host.queue = host.queue.filter((entry) => entry.id !== queued.id);
      if (entry?.after !== null) host.chain = taskId;
      await writeHost(root, host);
    }
    await writeCurrentRun(root, id);
    return prepared;
  };
  const prepared = await withDispatchLock(root, async () => {
    await existingWorktree(root, options.branch);
    const state = await withRunLock(root, async () => {
      const state = await readState();
      const { previous, subTicket, host, running, taskId } = state;
      // Automatic hand-overs need the recorded agent; queued ones reach this
      // check only at launch. Refuse bad present homes before worktree writes.
      if (await newSessionReason(previous, options.newSession, provider))
        await resolveRoleHome();
      if (
        !queued &&
        subTicket &&
        (running.length >= config.sub_tickets.max_parallel ||
          host?.queue.some((entry) => entry.after === null))
      ) {
        if (!host || isFinished(host.state))
          throw new Error(
            `No free sub-ticket slot. Running: ${running.map((agent) => `${agent.name} (${agent.task})`).join(", ")}. Wait for one to finish.`,
          );
        if (!taskId) throw new Error("A sub-ticket needs a task.");
        host.queue.push({
          id: randomUUID(),
          after: null,
          task: taskId,
          role: options.role,
          branch: options.branch,
          promptFile: resolve(cwd, options.promptFile),
          ...(options.resume === undefined ? {} : { resume: options.resume }),
          ...(options.newSession === undefined
            ? {}
            : { newSession: options.newSession }),
          ...(options.attachDiff === undefined
            ? {}
            : { attachDiff: options.attachDiff }),
          ...(options.from === undefined ? {} : { from: options.from }),
        });
        await writeHost(root, host);
        return `Queued ${taskId}: ${running.length} workers are running.`;
      }
      return state;
    });
    if (typeof state === "string") return state;
    const branchExists = await git(
      "git",
      ["show-ref", "--verify", "--quiet", `refs/heads/${options.branch}`],
      { cwd: root },
    ).then(
      () => true,
      () => false,
    );
    if (
      !branchExists &&
      state.subTicket &&
      !state.host &&
      options.from === undefined
    )
      throw new Error(
        "A new sub-ticket branch without a managed host needs --from <ref>. Name the parent's commit or branch.",
      );
    // Git may take long here, so other processes must be able to use the state.
    await ensureWorktree(
      root,
      options.branch,
      options.from ??
        (state.host && options.branch !== state.host.branch
          ? `refs/heads/${state.host.branch}`
          : "HEAD"),
    );
    const attached =
      options.attachDiff === undefined
        ? ""
        : `\n\n${await reviewInputs(worktree, options.attachDiff)}`;
    // The state may have changed meanwhile: `record` reads and checks it again.
    const prepared = await withRunLock(root, () => record(attached));
    if (queued) await startQueuedAgent(root, id, prepared.agent);
    return prepared;
  });
  if (typeof prepared === "string") return prepared;
  if (queued) {
    reportNewSession(prepared);
    return prepared.agent.name;
  }
  const { sent, newSession, previousHome: _previousHome, ...task } = prepared;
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
      resumed: Boolean(options.resume) && !newSession,
      ...(newSession ? { new_session: newSession } : {}),
      ...(task.agent.model ? { model: task.agent.model } : {}),
      ...(task.agent.effort ? { effort: task.agent.effort } : {}),
      ...(task.agent.home ? { home: task.agent.home } : {}),
      sent,
    });
    dispatched = true;
    await startWorker(task);
    reportNewSession(prepared);
  } catch (error) {
    // Events before the published state, as in the monitor. A monitor that
    // received the task records its own exit before it reports the error;
    // record one only for a recorded dispatch whose monitor never got that far.
    const eventError = await updateOwnedAttempt(
      root,
      task.run,
      task.agent,
      null,
      { status: "failed", ended_at: new Date().toISOString() },
      dispatched ? () => recordFailedStart(root, task.run, attempt) : undefined,
    ).then(
      () => undefined,
      (failure: unknown) => failure,
    );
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

export async function recoverQueuedAgent(
  root: string,
  run: string,
  agent: AgentRecord,
  supervisor: string,
): Promise<void> {
  await withDispatchLock(root, async () => {
    const host = await readHost(root, run);
    if (
      !host ||
      host.stop !== null ||
      isFinished(host.state) ||
      host.supervisor !== supervisor
    )
      return;
    const current = (await readRunOrEmpty(root, run)).agents.find(
      (entry) => entry.name === agent.name,
    );
    if (current) await startQueuedAgent(root, run, current);
  });
}

/** Replaying a committed launch is safe: the monitor claims the attempt before spawning. */
export async function startQueuedAgent(
  root: string,
  run: string,
  agent: AgentRecord,
): Promise<void> {
  const pending = agent.pending_dispatch;
  if (!pending || agent.status !== "running" || agent.monitor_pid) return;
  const attempt = { agent: agent.name, attempt: agent.attempt ?? 1 };
  try {
    if (
      !(await readEvents(root, run)).some(
        (event) =>
          event.type === "agent.dispatched" &&
          event.agent === agent.name &&
          event.attempt === attempt.attempt,
      )
    ) {
      await appendEvent(root, run, {
        source: "cli",
        type: "agent.dispatched",
        ...attempt,
        role: agent.role,
        kind: agent.kind,
        branch: pending.branch,
        task: agent.task ?? null,
        resumed: pending.resumed,
        ...(pending.new_session ? { new_session: pending.new_session } : {}),
        sent: pending.sent,
        ...(agent.model ? { model: agent.model } : {}),
        ...(agent.effort ? { effort: agent.effort } : {}),
        ...(agent.home ? { home: agent.home } : {}),
      });
    }
    await startWorker({
      root,
      run,
      agent,
      command: pending.command,
      ...(pending.stdin === undefined ? {} : { stdin: pending.stdin }),
      ...(pending.usageBaseline
        ? { usageBaseline: pending.usageBaseline }
        : {}),
    });
  } catch (error) {
    const failed = await updateOwnedAttempt(
      root,
      run,
      agent,
      null,
      { status: "failed", ended_at: new Date().toISOString() },
      () => recordFailedStart(root, run, attempt),
    );
    // Another monitor claimed or finished this attempt while startup failed.
    // Its result decides the chain; this second start must not break it.
    if (!failed) return;
    throw error;
  }
}
