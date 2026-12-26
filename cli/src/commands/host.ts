import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout } from "node:timers/promises";
import { boardNotice } from "../board/auto.js";
import { detectRepo, runGh } from "../board/github.js";
import { type HostConfig, loadConfig } from "../config/index.js";
import { appendEvent, readEvents } from "../events/log.js";
import type { BlockReason } from "../events/schema.js";
import { reduceTasks } from "../events/tasks.js";
import { branchStatus, checkReasons, subTicketReasons } from "../host/merge.js";
import { requirementFile, summaryFile } from "../host/prompts.js";
import { openQuestions, questionKey } from "../host/rules.js";
import {
  beat,
  type HostRecord,
  type HostState,
  isFinished,
  needsSupervisor,
  newSupervisor,
  openHosts,
  readHost,
  supervisorAlive,
  turnAlive,
  updateHost,
  writeHost,
} from "../host/state.js";
import type { SupervisorTask } from "../host/supervisor.js";
import { startDetached } from "../run/detached.js";
import { PROJECT_ENV, RUN_ENV, selectRun } from "../run/select.js";
import {
  git,
  projectPaths,
  readRunOrEmpty,
  recoverSupervisorLocks,
  runDirectory,
  validateId,
  withDispatchLock,
  withRunLock,
} from "../run/store.js";
import {
  ensureWorktree,
  requireFreeBranch,
  validateBranch,
} from "./dispatch.js";
import { parseLevel } from "./level.js";

export interface HostStartOptions {
  run: string;
  branch: string;
  promptFile: string;
  afterRun?: string;
  level?: string;
}

/** What `fenrir host wait` prints: why the front has something to do. */
export interface HostEvent {
  run: string;
  title: string | null;
  state: "waiting-user" | "blocked" | "closed" | "stopped" | "interrupted";
  /** Tasks the user must decide. */
  questions: { task: string; title: string; text: string }[];
  reason: BlockReason | null;
  note: string | null;
  /** What the last turn was not permitted to do; an answer cannot change it. */
  denied: string[];
  /** The host's last words. */
  message: string;
  turns: number;
  /** The board's address, or why it did not start; null before the first task. */
  board: string | null;
  summary_file: string | null;
}

async function project(cwd: string): Promise<string> {
  const { root } = await projectPaths(cwd);
  const own = process.env[RUN_ENV];
  // A host that starts, answers or stops hosts would decide for the user.
  if (own && process.env[PROJECT_ENV])
    throw new Error(
      `This session is the host of run "${own}". fenrir host is for the conversation with the user.`,
    );
  return root;
}

async function hostConfig(root: string): Promise<HostConfig> {
  const { host } = await loadConfig(root);
  if (!host)
    throw new Error(
      "No host section in .fenrir/config.yaml. Run fenrir setup --host to draft one, or run the skill as the host in this conversation.",
    );
  return host;
}

async function startSupervisor(root: string, run: string, id: string) {
  const extension = import.meta.url.endsWith(".ts") ? "ts" : "js";
  const task: SupervisorTask = { root, run, id };
  try {
    await startDetached(
      new URL(`../host/worker.${extension}`, import.meta.url),
      task,
      { cwd: root, label: "Host supervisor" },
    );
  } catch (error) {
    const note = `The supervisor did not start: ${error instanceof Error ? error.message : String(error)}`;
    await updateHost(root, run, async (host) => {
      if (host.supervisor !== id) return;
      host.state = "blocked";
      host.reason = "error";
      host.note = note;
      host.supervisor = null;
      await appendEvent(root, run, {
        source: "cli",
        type: "host.blocked",
        reason: "error",
        note,
      });
    });
    throw new Error(`${note} Try fenrir host resume --run ${run}.`, {
      cause: error,
    });
  }
}

async function exists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false,
  );
}

async function commit(root: string, ref: string): Promise<string> {
  const { stdout } = await git(
    "git",
    ["rev-parse", "--verify", `${ref}^{commit}`],
    { cwd: root },
  );
  return stdout.trim();
}

export async function hostStart(
  options: HostStartOptions,
  cwd = process.cwd(),
): Promise<string> {
  const level =
    options.level === undefined ? undefined : parseLevel(options.level);
  const root = await project(cwd);
  const run = selectRun(root, options.run);
  const config = await hostConfig(root);
  const requirement = await readFile(resolve(cwd, options.promptFile), "utf8");
  if (!requirement.trim())
    throw new Error("Prompt file is empty. Write the requirement into it.");
  const after = options.afterRun ? validateId(options.afterRun) : null;
  if (after && !(await exists(join(root, summaryFile(after)))))
    throw new Error(
      `Run "${after}" has no summary at ${summaryFile(after)}. Name a finished run.`,
    );
  const base = (
    await git("git", ["symbolic-ref", "--quiet", "--short", "HEAD"], {
      cwd: root,
    }).catch(() => {
      throw new Error("The main checkout is not on a branch. Check one out.");
    })
  ).stdout.trim();
  await validateBranch(root, options.branch);
  const id = newSupervisor();
  const directory = runDirectory(root, run);
  const requireFree = async () => {
    if (
      (await exists(join(directory, "events.jsonl"))) ||
      (await exists(join(directory, "run.json"))) ||
      (await exists(join(directory, "host.json")))
    )
      throw new Error(
        `Run "${run}" already exists. Choose a new id, or continue a managed run with fenrir host resume.`,
      );
    const open = await openHosts(root);
    if (open.length >= config.max_open) {
      if (config.max_open === 1 && open.length === 1)
        throw new Error(
          `Run "${open[0]}" still has an open host. One managed host runs per project: finish it, or fenrir host stop --run ${open[0]} --reason <text>.`,
        );
      throw new Error(
        `Open hosts: ${open.join(", ")}. The host.max_open limit is ${config.max_open}. Finish one, or fenrir host stop --run <id> --reason <text>.`,
      );
    }
    await requireFreeBranch(root, run, options.branch);
  };
  const record = async (baseCommit: string, head: string) => {
    await requireFree();
    const now = new Date().toISOString();
    await mkdir(directory, { recursive: true });
    await writeFile(join(root, requirementFile(run)), requirement);
    await appendEvent(root, run, {
      source: "cli",
      type: "host.started",
      branch: options.branch,
      resumed: false,
      ...(level === undefined ? {} : { level }),
    });
    await beat(root, run);
    await writeHost(root, {
      run,
      branch: options.branch,
      base,
      base_commit: baseCommit,
      head,
      after_run: after,
      session_id: null,
      state: "running",
      supervisor: id,
      turns: 0,
      turn_limit: config.max_turns,
      turn: null,
      turn_news: null,
      probed: false,
      briefed: false,
      resumed: false,
      delivered: [],
      queue: [],
      start_failures: [],
      chain_results: [],
      chain: null,
      queue_break: null,
      fresh: false,
      answers: [],
      answered: [],
      user_answers: [],
      checks_reported: null,
      reminders: 0,
      denied: [],
      board: null,
      message: "",
      reason: null,
      note: null,
      stop: null,
      started_at: now,
      updated_at: now,
    });
  };
  await withDispatchLock(root, async () => {
    await withRunLock(root, requireFree);
    // Git may take long here, so other processes must be able to use the state.
    await ensureWorktree(root, options.branch, "HEAD");
    const baseCommit = await commit(root, "HEAD");
    const head = await commit(root, `refs/heads/${options.branch}`);
    // The state may have changed meanwhile: `record` checks it again.
    await withRunLock(root, () => record(baseCommit, head));
  });
  await startSupervisor(root, run, id);
  const board = await boardNotice(root, run, false);
  return `Started the host of run ${run}. Follow it with fenrir host wait --run ${run}.${board ? `\n${board}` : ""}`;
}

async function managed(root: string, run: string): Promise<HostRecord> {
  const host = await readHost(root, run);
  if (!host)
    throw new Error(
      `Run "${run}" has no managed host. Start one with fenrir host start.`,
    );
  return host;
}

async function recoverSupervisor(root: string, run: string): Promise<void> {
  const content = await readFile(
    join(runDirectory(root, run), "host.beat"),
    "utf8",
  ).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return "";
    throw error;
  });
  const pid = Number(content);
  if (Number.isSafeInteger(pid) && pid > 0)
    await recoverSupervisorLocks(root, pid);
}

export async function hostCheck(
  options: { run: string },
  cwd = process.cwd(),
): Promise<{ message: string; code: 0 | 2 }> {
  const root = await project(cwd);
  const run = selectRun(root, options.run);
  const host = await managed(root, run);
  if (isFinished(host.state))
    throw new Error(`The host of run "${run}" is ${host.state}.`);
  const status = await branchStatus({
    root,
    ...host,
    baseCommit: host.base_commit,
    gh: (await detectRepo(root)) ? runGh(root) : null,
  });
  const reasons = [
    ...checkReasons(status),
    ...(await subTicketReasons(
      root,
      host,
      reduceTasks(await readEvents(root, run)),
    )),
  ];
  if (reasons.length > 0) return { message: reasons.join("\n"), code: 2 };
  const pr = status.pr;
  return {
    message: pr
      ? `Pull request #${pr.number} (${pr.url}), head ${pr.head}, base ${status.base}: ${pr.checks.length ? `${pr.checks.length} checks passed` : "GitHub reports no checks"}.`
      : `Branch ${host.branch} is up to date with base ${host.base}.`,
    code: 0,
  };
}

export async function hostAnswer(
  options: { run: string; task: string; file: string },
  cwd = process.cwd(),
): Promise<string> {
  const root = await project(cwd);
  const run = selectRun(root, options.run);
  const text = (await readFile(resolve(cwd, options.file), "utf8")).trim();
  if (!text) throw new Error("The answer file is empty.");
  await managed(root, run);
  const id = newSupervisor();
  const alive = await supervisorAlive(root, run);
  const { left, start, blocked } = await updateHost(root, run, async (host) => {
    if (isFinished(host.state))
      throw new Error(`The host of run "${run}" is ${host.state}.`);
    const questions = openQuestions(reduceTasks(await readEvents(root, run)));
    const question = questions.find((task) => task.id === options.task);
    if (!question)
      throw new Error(
        `Task "${options.task}" does not wait for the user. ${questions.length > 0 ? `Waiting: ${questions.map((task) => task.id).join(", ")}.` : "No task does."}`,
      );
    await appendEvent(root, run, {
      source: "host",
      type: "task.status",
      task: options.task,
      status: "running",
      note: text,
    });
    if (host.answers.length === 0) host.answered = [];
    host.answers.push({ task: options.task, text });
    host.answered.push(questionKey(question));
    host.user_answers.push({
      task: options.task,
      at: new Date().toISOString(),
    });
    const rest = questions.filter((task) => task !== question);
    // A blocked host needs `resume`; one that waits for agents picks the answer up itself.
    const idle =
      host.state === "waiting-user" && !(host.supervisor !== null && alive);
    const wakes = rest.length === 0 && idle;
    if (wakes) {
      host.state = "running";
      host.supervisor = id;
      await beat(root, run);
    } else if (rest.length === 0 && host.state === "waiting-user")
      host.state = "running";
    return {
      left: rest.map((task) => task.id),
      start: wakes,
      blocked: host.state === "blocked",
    };
  });
  if (start) await startSupervisor(root, run, id);
  if (blocked)
    return `Recorded the answer to ${options.task}. The host is blocked; continue with fenrir host resume --run ${run}.`;
  return left.length > 0
    ? `Recorded the answer to ${options.task}. Still waiting for: ${left.join(", ")}.`
    : `Recorded the answer to ${options.task}.`;
}

export async function hostResume(
  options: { run: string },
  cwd = process.cwd(),
): Promise<string> {
  const root = await project(cwd);
  const run = selectRun(root, options.run);
  const config = await hostConfig(root);
  await managed(root, run);
  const id = newSupervisor();
  const alive = await supervisorAlive(root, run);
  if (!alive) await recoverSupervisor(root, run);
  const hasTasks = await updateHost(root, run, async (host) => {
    if (isFinished(host.state))
      throw new Error(`The host of run "${run}" is ${host.state}.`);
    if (host.state === "waiting-user" && host.supervisor === null)
      throw new Error(
        `The host of run "${run}" waits for the user. Pass the answer with fenrir host answer.`,
      );
    if (host.supervisor !== null && alive)
      throw new Error(`The host of run "${run}" is already at work.`);
    if (turnAlive(host))
      throw new Error(
        `The interrupted turn of run "${run}" still runs as process ${host.turn?.pid}. Wait until it ends, then retry.`,
      );
    const interrupted =
      host.turn !== null || host.resumed || host.reason === "turn-failed";
    host.state = "running";
    host.supervisor = id;
    host.turn = null;
    host.turn_news = null;
    host.turn_limit = host.turns + config.max_turns;
    const busy = (await readRunOrEmpty(root, run)).agents.some(
      (agent) => agent.status === "running",
    );
    host.resumed =
      host.briefed &&
      (interrupted ||
        (host.chain === null &&
          !busy &&
          !host.queue.some((entry) => entry.after === null)));
    host.answered = [];
    host.reminders = 0;
    host.denied = [];
    host.reason = null;
    host.note = null;
    host.board = null;
    await beat(root, run);
    await appendEvent(root, run, {
      source: "cli",
      type: "host.started",
      branch: host.branch,
      resumed: true,
    });
    return reduceTasks(await readEvents(root, run)).length > 0;
  });
  await startSupervisor(root, run, id);
  const board = await boardNotice(root, run, hasTasks);
  return `Resumed the host of run ${run}.${board ? `\n${board}` : ""}`;
}

export async function hostStop(
  options: { run: string; reason: string },
  cwd = process.cwd(),
): Promise<string> {
  const root = await project(cwd);
  const run = selectRun(root, options.run);
  const reason = options.reason.trim();
  if (!reason) throw new Error("Provide a non-empty --reason.");
  await managed(root, run);
  if (!(await supervisorAlive(root, run))) await recoverSupervisor(root, run);
  await withDispatchLock(root, () =>
    updateHost(root, run, (host) => {
      if (isFinished(host.state))
        throw new Error(`The host of run "${run}" is already ${host.state}.`);
      host.stop = reason;
      host.turn_news = null;
      host.queue = [];
      host.chain = null;
    }),
  );
  // A live supervisor ends its own turn; it alone knows the process is its own.
  while (
    (await managed(root, run)).supervisor !== null &&
    (await supervisorAlive(root, run))
  )
    await setTimeout(200);
  await updateHost(root, run, async (host) => {
    if (isFinished(host.state)) return;
    host.state = "stopped";
    host.supervisor = null;
    host.note = reason;
    await appendEvent(root, run, {
      source: "cli",
      type: "host.closed",
      status: "stopped",
      note: reason,
    });
  });
  return `Stopped the host of run ${run}. Agents it started run to their end.`;
}

const FRONT_STATES: readonly HostState[] = [
  "waiting-user",
  "blocked",
  "closed",
  "stopped",
];
/** A stale heartbeat counts only after this long: a computer that slept needs a moment. */
const staleMs = 6_000;

export async function hostWait(
  options: { run: string; timeout?: string },
  cwd = process.cwd(),
): Promise<{ message: string; code: 0 | 2 | 3 }> {
  const root = await project(cwd);
  const run = selectRun(root, options.run);
  const seconds =
    options.timeout === undefined
      ? Number.POSITIVE_INFINITY
      : Number(options.timeout);
  if (options.timeout?.trim() === "" || !(seconds >= 0))
    throw new Error("Invalid timeout. Use a non-negative number of seconds.");
  const deadline = performance.now() + seconds * 1000;
  let staleSince: number | undefined;
  for (;;) {
    const host = await managed(root, run);
    const events = await readEvents(root, run);
    const questions = openQuestions(reduceTasks(events));
    let state: HostEvent["state"] | undefined;
    if (FRONT_STATES.includes(host.state)) {
      // Between an answer and the host's next step there is nothing to ask.
      if (host.state !== "waiting-user" || questions.length > 0)
        state = host.state as HostEvent["state"];
    } else if (
      needsSupervisor(host.state) &&
      !(await supervisorAlive(root, run))
    ) {
      staleSince ??= performance.now();
      if (performance.now() - staleSince >= staleMs) state = "interrupted";
    } else staleSince = undefined;
    if (state) {
      const event: HostEvent = {
        run,
        title:
          events
            .flatMap((event) =>
              event.type === "phase.marked" && event.title !== undefined
                ? [event.title]
                : [],
            )
            .at(-1) ?? null,
        state,
        questions: questions.map((task) => ({
          task: task.id,
          title: task.title,
          text: task.note ?? "",
        })),
        reason: host.reason,
        note:
          state === "interrupted"
            ? `The supervisor is gone. Continue with fenrir host resume --run ${run}.`
            : host.note,
        denied: host.denied,
        message: host.message,
        turns: host.turns,
        board: host.board,
        summary_file: state === "closed" ? summaryFile(run) : null,
      };
      return {
        message: JSON.stringify(event),
        code: state === "blocked" || state === "interrupted" ? 2 : 0,
      };
    }
    if (performance.now() >= deadline)
      return {
        message: `Timed out waiting for the host of run "${run}" (${host.state}).`,
        code: 3,
      };
    await setTimeout(Math.min(500, Math.max(1, deadline - performance.now())));
  }
}
