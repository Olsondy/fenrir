import type { BlockReason, RunEvent } from "../events/schema.js";
import type { Task } from "../events/tasks.js";
import type { AgentRecord } from "../run/store.js";
import type { MergeFacts } from "./merge.js";
import type { HostRecord, HostState } from "./state.js";
import type { TurnResult } from "./turn.js";

export const summaryLimit = 6_000;
const reminderLimit = 2;

/** Why the host's next turn starts. */
export type Wake =
  | { why: "probe" }
  | { why: "brief" }
  | { why: "news"; agents: AgentRecord[] }
  | { why: "resumed"; agents: AgentRecord[] }
  | { why: "checks"; facts: MergeFacts }
  | { why: "reminder"; gaps: string[] };

export type Step =
  | { do: "wake"; wake: Wake }
  | { do: "wait"; state: HostState }
  /** Nothing can happen before the user answers. */
  | { do: "ask" }
  | { do: "block"; reason: BlockReason; note: string }
  | { do: "close" };

export function attemptKeyOf(agent: AgentRecord): string {
  return `${agent.name}#${agent.attempt ?? 1}`;
}

/** Tells two questions apart: the same task with the same text is the same question. */
export function questionKey(task: Pick<Task, "id" | "note">): string {
  return JSON.stringify([task.id, task.note]);
}

export function openQuestions(tasks: readonly Task[]): Task[] {
  return tasks.filter((task) => task.status === "waiting-user");
}

/**
 * The next step as far as the run's own records decide it; null when it
 * depends on the merge and the closing conditions.
 */
export function stepFromRun(
  host: HostRecord,
  tasks: readonly Task[],
  agents: readonly AgentRecord[],
): Step | null {
  const finished = agents.filter(
    (agent) =>
      agent.status !== "running" &&
      !host.delivered.includes(attemptKeyOf(agent)),
  );
  const questions = openQuestions(tasks);
  const news =
    finished.length > 0 || (host.answers.length > 0 && questions.length === 0);
  const wake: Wake | null = !host.probed
    ? { why: "probe" }
    : !host.briefed
      ? { why: "brief" }
      : host.resumed
        ? { why: "resumed", agents: finished }
        : news
          ? { why: "news", agents: finished }
          : null;
  if (wake) {
    return host.turns >= host.turn_limit
      ? tooManyTurns(host)
      : { do: "wake", wake };
  }
  const busy = agents.some((agent) => agent.status === "running");
  if (questions.length > 0) {
    if (busy) return { do: "wait", state: "waiting-user" };
    if (questions.every((task) => host.answered.includes(questionKey(task)))) {
      return {
        do: "block",
        reason: host.denied.length > 0 ? "permission" : "no-progress",
        note: `The host asked the same question again after the answer: ${questions.map((task) => `${task.id}: ${task.note ?? ""}`).join("; ")}${deniedText(host.denied)}`,
      };
    }
    return { do: "ask" };
  }
  return busy ? { do: "wait", state: "waiting-agent" } : null;
}

function tooManyTurns(host: HostRecord): Step {
  return {
    do: "block",
    reason: "max-turns",
    note: `The host used ${host.turns} turns. fenrir host resume allows as many again as host.max_turns.`,
  };
}

export function deniedText(denied: readonly string[]): string {
  return denied.length > 0 ? ` Not permitted: ${denied.join("; ")}.` : "";
}

/**
 * Why a managed host may not start building, or undefined. The user signs off
 * the plan: an answer passed on by the front after the sign-off phase began,
 * not the host's own record of one.
 */
export function missingSignoff(
  host: Pick<HostRecord, "user_answers">,
  events: readonly RunEvent[],
): string | undefined {
  const asked = events
    .flatMap((event) =>
      event.type === "phase.marked" && event.phase === "signoff"
        ? [event.at]
        : [],
    )
    .at(-1);
  if (asked && host.user_answers.some((answer) => answer.at >= asked))
    return undefined;
  return "The user has not signed off the plan. Mark the phase signoff, set a task owned by the user to waiting-user with the plan summary in --note, and end your turn. This holds also when no decision is open.";
}

/** What keeps the run from closing; empty when the host can be closed. */
export function closingGaps(
  tasks: readonly Task[],
  facts: MergeFacts,
  /** Length of `summary.md`; null when it is missing. */
  summary: number | null,
): string[] {
  const open = tasks.filter(
    (task) => task.status !== "done" && task.status !== "dropped",
  );
  const gaps: string[] = [];
  if (open.length > 0)
    gaps.push(
      `open tasks: ${open.map((task) => `${task.id} (${task.status})`).join(", ")}`,
    );
  else if (!tasks.some((task) => task.status === "done"))
    gaps.push("no task is done");
  if (!facts.merged)
    gaps.push(
      facts.pr?.state === "MERGED"
        ? `pull request #${facts.pr.number} is merged without the branch's last commit ${facts.head.slice(0, 12)}`
        : facts.pr
          ? `pull request #${facts.pr.number} is ${facts.pr.state.toLowerCase()}, not merged`
          : "the branch is not merged",
    );
  if (facts.dirty) gaps.push("the feature worktree has uncommitted changes");
  if (summary === null || summary === 0) gaps.push("summary.md is missing");
  else if (summary > summaryLimit)
    gaps.push(
      `summary.md has ${summary} characters; the limit is ${summaryLimit}`,
    );
  return gaps;
}

/** The next step once no agent runs, no question is open and nothing is undelivered. */
export function stepFromMerge(
  host: HostRecord,
  facts: MergeFacts,
  gaps: string[],
  /** GitHub had time to register checks for the pull request's commit. */
  checksSettled: boolean,
): Step {
  if (gaps.length === 0) return { do: "close" };
  if (facts.pr?.state === "OPEN" && host.checks_reported !== facts.pr.head) {
    const { checks } = facts.pr;
    const pending = checks.some((check) => check.result === "pending");
    if (pending || (checks.length === 0 && !checksSettled))
      return { do: "wait", state: "waiting-checks" };
    return host.turns >= host.turn_limit
      ? tooManyTurns(host)
      : { do: "wake", wake: { why: "checks", facts } };
  }
  if (host.denied.length > 0) {
    return {
      do: "block",
      reason: "permission",
      note: `The host ended its turn without another way forward.${deniedText(host.denied)} Allow what it needs in host.launch_args, or remove what gets in the way.`,
    };
  }
  if (host.reminders >= reminderLimit) {
    return {
      do: "block",
      reason: "no-progress",
      note: `Two reminders changed nothing. Still missing: ${gaps.join("; ")}.`,
    };
  }
  return host.turns >= host.turn_limit
    ? tooManyTurns(host)
    : { do: "wake", wake: { why: "reminder", gaps } };
}

/** What each host needs before it can do anything; run as given in the first turn. */
export function probeCommands(run: string, branch: string): string[] {
  return [
    `fenrir status --run ${run}`,
    "git status --short",
    `git -C .worktree/${branch} status --short`,
  ];
}

function squeeze(command: string): string {
  return command.replace(/["']/g, "").replace(/\s+/g, " ").trim();
}

/** Why the preflight failed, or null. Only the output stream counts, not what the host says. */
export function probeFailure(
  turn: TurnResult,
  commands: readonly string[],
): string | null {
  if (turn.permission_mode === "bypassPermissions") {
    return "Claude Code runs with its permission checks off. Add --permission-mode default to host.launch_args.";
  }
  const missing = commands.filter(
    (command) =>
      !turn.calls.some(
        (call) => !call.failed && squeeze(call.command) === squeeze(command),
      ),
  );
  if (missing.length === 0) return null;
  const shell = turn.tools.some(
    (tool) => tool === "Bash" || tool === "PowerShell",
  );
  const hint =
    turn.tools.length > 0 && !shell
      ? " Claude Code offered no shell tool. Check --tools in host.launch_args; on Windows, set CLAUDE_CODE_GIT_BASH_PATH to Git's bash.exe."
      : turn.denied.length > 0
        ? " Allow them in host.launch_args. A hook in the user's Claude Code settings may also rewrite commands so that the allowed form no longer matches."
        : "";
  return `The host could not run: ${missing.join("; ")}.${deniedText(turn.denied)}${hint}`;
}
