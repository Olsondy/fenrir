import { runLevel } from "../events/level.js";
import type { BlockReason, RunEvent, RunLevel } from "../events/schema.js";
import { reduceTasks, type Task } from "../events/tasks.js";
import { samePath } from "../run/paths.js";
import type { AgentRecord } from "../run/store.js";
import type { MergeFacts } from "./merge.js";
import type { HostRecord, HostState } from "./state.js";
import type { TurnResult } from "./turn.js";

export const summaryLimit = 6_000;
const reminderLimit = 2;
const reworkLimit = 3;

/** Why the host's next turn starts. */
export type Wake =
  | { why: "probe" }
  | { why: "brief" }
  | {
      why: "fresh";
      reason: "signoff" | "review";
      agents: AgentRecord[];
      running?: AgentRecord[];
    }
  | { why: "news"; agents: AgentRecord[]; running?: AgentRecord[] }
  | { why: "resumed"; agents: AgentRecord[]; running?: AgentRecord[] }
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
  firstLines: ReadonlyMap<string, string> = new Map(),
  reason: "signoff" | "review" = "signoff",
): Step | null {
  const results = new Map(
    [...host.chain_results, ...agents].map((agent) => [
      attemptKeyOf(agent),
      agent,
    ]),
  );
  const finished = [...results.values()].filter(
    (agent) =>
      agent.status !== "running" &&
      !host.delivered.includes(attemptKeyOf(agent)),
  );
  const questions = openQuestions(tasks);
  const running = agents.filter((agent) => agent.status === "running");
  const busy =
    running.length > 0 || host.queue.some((entry) => entry.after === null);
  const urgent =
    finished.some((agent) => {
      const line = firstLines.get(attemptKeyOf(agent)) ?? "";
      return (
        agent.status === "failed" ||
        (line.startsWith("STATUS:") && line !== "STATUS: done")
      );
    }) ||
    host.start_failures.length > 0 ||
    host.queue_break !== null ||
    (host.answers.length > 0 && questions.length === 0);
  const news = urgent || (finished.length > 0 && !busy);
  const urgentOutsideChain =
    host.start_failures.length > 0 ||
    host.queue_break !== null ||
    finished.some((agent) => {
      const line = firstLines.get(attemptKeyOf(agent)) ?? "";
      return (
        agent.task !== host.chain &&
        (agent.status === "failed" ||
          (line.startsWith("STATUS:") && line !== "STATUS: done"))
      );
    });
  if (
    (host.chain !== null || host.queue.some((entry) => entry.after !== null)) &&
    !host.resumed &&
    !urgentOutsideChain
  )
    return {
      do: "wait",
      state: questions.length > 0 ? "waiting-user" : "waiting-agent",
    };
  const wake: Wake | null = !host.probed
    ? { why: "probe" }
    : !host.briefed
      ? { why: "brief" }
      : host.fresh
        ? {
            why: "fresh",
            reason,
            agents: finished,
            ...(running.length ? { running } : {}),
          }
        : host.resumed
          ? {
              why: "resumed",
              agents: finished,
              ...(running.length ? { running } : {}),
            }
          : news
            ? {
                why: "news",
                agents: finished,
                ...(running.length ? { running } : {}),
              }
            : null;
  if (wake) {
    return host.turns >= host.turn_limit
      ? tooManyTurns(host)
      : { do: "wake", wake };
  }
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

/** Only the latest attempt of a task can release its successor. */
export function latestLink(
  agents: readonly AgentRecord[],
  task: string,
): AgentRecord | undefined {
  return agents
    .filter((agent) => agent.task === task)
    .sort((a, b) => a.started_at.localeCompare(b.started_at))
    .at(-1);
}

export function queueAfterReason(
  host: HostRecord,
  agents: readonly AgentRecord[],
  card: {
    after: string;
    task: string;
    branch: string;
    resume?: string;
    newSession?: boolean;
  },
  worktree: string,
): string | undefined {
  if (card.newSession && !card.resume)
    return "--new-session requires --resume.";
  if (host.stop !== null) return "The host is stopping.";
  const news =
    host.state === "running" && host.turn_news?.turn === host.turns
      ? host.turn_news
      : null;
  if (
    host.queue_break &&
    JSON.stringify(host.queue_break) !== JSON.stringify(news?.queue_break)
  )
    return "The previous chain broke; wait for the host to receive its results.";
  const received = [...host.delivered, ...(news?.agents ?? [])];
  if (
    card.task === card.after ||
    host.queue.some((entry) => entry.task === card.task) ||
    host.chain === card.task ||
    [...agents, ...host.chain_results].some(
      (agent) =>
        agent.task === card.task &&
        (agent.status === "running" || !received.includes(attemptKeyOf(agent))),
    )
  )
    return `Task "${card.task}" is already in the chain or awaiting delivery.`;
  if (card.resume && host.queue.some((entry) => entry.resume === card.resume))
    return `Agent "${card.resume}" is already queued earlier in the chain.`;
  const tail = host.queue.filter((entry) => entry.after !== null).at(-1);
  if (tail)
    return tail.task === card.after
      ? undefined
      : `Task "${card.after}" is not the last queued task "${tail.task}".`;
  const previous = latestLink(agents, card.after);
  if (
    !previous ||
    !samePath(previous.worktree, worktree) ||
    (previous.status !== "running" &&
      received.includes(attemptKeyOf(previous))) ||
    (host.chain !== null && host.chain !== card.after)
  )
    return `Task "${card.after}" is not this run's running or undelivered last agent on branch "${card.branch}".`;
  return undefined;
}

export type ChainStep =
  | { do: "wait" }
  | { do: "start" }
  | { do: "end" }
  | { do: "break"; reason: string };

export function stepFromChain(
  host: HostRecord,
  agent: AgentRecord | undefined,
  message: string,
): ChainStep {
  if (!agent)
    return { do: "break", reason: `No agent found for task ${host.chain}.` };
  if (agent.status === "running") return { do: "wait" };
  if (agent.status === "failed")
    return {
      do: "break",
      reason: `Task ${host.chain} failed (${attemptKeyOf(agent)}).`,
    };
  if (!host.queue.some((entry) => entry.after !== null)) return { do: "end" };
  if (
    message
      .split(/\r?\n/)
      .find((line) => line.trim())
      ?.trim() !== "STATUS: done"
  )
    return {
      do: "break",
      reason: `Task ${host.chain} did not report STATUS: done as its first non-empty line (${attemptKeyOf(agent)}).`,
    };
  return { do: "start" };
}

export function needsFreshSession(
  host: HostRecord,
  events: readonly RunEvent[],
  planLength: number,
  checkLength = 0,
): boolean {
  const review = events.findIndex(
    (event) => event.type === "phase.marked" && event.phase === "review",
  );
  if (
    runLevel(events) === "full" &&
    review >= 0 &&
    planLength > 0 &&
    checkLength > 0 &&
    !events
      .slice(review + 1)
      .some((event) => event.type === "host.turn_started" && event.fresh)
  )
    return true;
  return (
    host.answers.length > 0 &&
    openQuestions(reduceTasks(events)).length === 0 &&
    events.filter((event) => event.type === "phase.marked").at(-1)?.phase ===
      "signoff" &&
    missingSignoff(host, events) === undefined &&
    runLevel(events) !== null &&
    planLength > 0
  );
}

export function freshReason(events: readonly RunEvent[]): "signoff" | "review" {
  return events
    .flatMap((event) =>
      event.type === "phase.marked" &&
      (event.phase === "signoff" || event.phase === "review")
        ? [event.phase]
        : [],
    )
    .at(-1) === "review"
    ? "review"
    : "signoff";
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
 * A lite run can build without a sign-off phase. Once shown, a plan needs an
 * answer from the front before the build can start.
 */
export function missingSignoff(
  host: Pick<HostRecord, "user_answers">,
  events: readonly RunEvent[],
  level = runLevel(events),
): string | undefined {
  const asked = events
    .flatMap((event) =>
      event.type === "phase.marked" && event.phase === "signoff"
        ? [event.at]
        : [],
    )
    .at(-1);
  if (!asked && level === "lite") return undefined;
  if (asked && host.user_answers.some((answer) => answer.at >= asked))
    return undefined;
  return "The user has not signed off the plan. Mark the phase signoff, set a task owned by the user to waiting-user with the plan summary in --note, and end your turn.";
}

/** undefined when the task may be dispatched, otherwise the error message. */
export function missingReworkAnswer(
  host: Pick<HostRecord, "user_answers"> | null,
  events: readonly RunEvent[],
  task: string,
): string | undefined {
  const lite = runLevel(events) === "lite";
  const owners = new Map<string, string | null>();
  const succeeded = new Set<string>();
  let count = 0;
  let latest = -1;
  let sendBack = 0;
  for (const [index, event] of events.entries()) {
    if (event.type === "agent.dispatched")
      owners.set(`${event.agent}#${event.attempt}`, event.task);
    else if (event.type === "agent.exited" && event.status === "succeeded") {
      const owner = owners.get(`${event.agent}#${event.attempt}`);
      if (owner && (lite || owner === task)) succeeded.add(owner);
    } else if (
      event.type === "task.status" &&
      event.status === "rework" &&
      succeeded.delete(event.task)
    ) {
      count++;
      if (event.task === task) {
        latest = index;
        sendBack = count;
      }
    }
  }
  const asked = events[latest];
  if (sendBack <= (lite ? 1 : reworkLimit) || !asked) return undefined;
  const questions = new Set(
    reduceTasks(events)
      .filter((entry) => entry.owner === "user" && entry.after.includes(task))
      .map((entry) => entry.id),
  );
  const answered = host
    ? host.user_answers.some(
        (answer) => questions.has(answer.task) && answer.at >= asked.at,
      )
    : events
        .slice(latest + 1)
        .some(
          (event) =>
            event.type === "task.status" &&
            event.status === "done" &&
            questions.has(event.task),
        );
  if (answered) return undefined;
  const next = host
    ? "dispatch after the answer"
    : "after the user's answer, set the question's task to done and dispatch";
  const scope = lite ? "The lite run" : `Task "${task}"`;
  return `${scope} has been sent back ${sendBack} times. Ask the user in a task added with --owner user --after ${task}, set it to waiting-user, and ${next}.`;
}

/** A new level needs a user answer after the last event that recorded one. */
export function missingLevelAgreement(
  host: Pick<HostRecord, "user_answers">,
  events: readonly RunEvent[],
  level: RunLevel,
): string | undefined {
  if (level === runLevel(events)) return undefined;
  const recorded = events
    .filter(
      (event) =>
        (event.type === "host.started" || event.type === "phase.marked") &&
        event.level !== undefined,
    )
    .at(-1);
  if (host.user_answers.some((answer) => !recorded || answer.at > recorded.at))
    return undefined;
  return "The level changes only with the user's agreement. Ask in a task set to waiting-user, and wait for the user's answer.";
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
