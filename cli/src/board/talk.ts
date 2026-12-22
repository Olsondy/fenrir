// Bundled by the board UI too (static export replay): no Node runtime imports.
import type { RunEvent } from "../events/schema.js";
import { agentWorktree, relativeText } from "./relative.js";
import type { RunSnapshot, TalkItem, TalkMessage } from "./types.js";

type Dispatched = Extract<RunEvent, { type: "agent.dispatched" }>;
type TaskStatusEvent = Extract<RunEvent, { type: "task.status" }>;

/** What one attempt was sent and, for logs without a recorded reply, what it last said. */
interface Attempt {
  dispatched: Dispatched;
  lastMessage: string | null;
}

/**
 * What was handed over in a run, in event order: dispatches (host to agent), replies (agent to
 * host), questions to the user and their answers, the host's judgments, and phases.
 */
export function buildTalk(
  events: readonly RunEvent[],
  snapshot: Pick<RunSnapshot, "run">,
): TalkItem[] {
  const items: TalkItem[] = [];
  const attempts = new Map<string, Attempt>();
  const owners = new Map<string, string>();
  /** Questions the user has not answered yet, by task. */
  const asked = new Map<string, TalkMessage>();
  /** Tasks whose answer is already shown; closing them without a note adds nothing. */
  const answered = new Set<string>();

  const onStatus = (event: TaskStatusEvent, index: number) => {
    const base = { index, at: event.at, task: event.task };
    const message = (from: string, to: string): TalkMessage => ({
      ...base,
      type: "message",
      from,
      to,
      agent: null,
      attempt: null,
      kind: null,
      text: event.note ?? null,
      complete: true,
      took_ms: null,
      status: null,
    });
    const question = asked.get(event.task);
    if (question) question.status = null;
    asked.delete(event.task);
    if (event.status === "waiting-user") {
      answered.delete(event.task);
      const next = message("host", "user");
      next.status = "waiting-user";
      asked.set(event.task, next);
      items.push(next);
      return;
    }
    const answer =
      event.verdict === undefined &&
      !["failed", "dropped", "rework"].includes(event.status) &&
      (question !== undefined ||
        (owners.get(event.task) === "user" && event.status === "done"));
    if (answer) {
      if (event.note === undefined && answered.has(event.task)) return;
      if (event.note !== undefined) answered.add(event.task);
      const next = message("user", "host");
      if (next.text === null) next.status = "done";
      items.push(next);
    } else if (
      event.note !== undefined ||
      event.verdict !== undefined ||
      event.status === "rework"
    ) {
      items.push({
        ...base,
        type: "judgment",
        who: owners.get(event.task) ?? "host",
        status: event.status,
        verdict: event.verdict ?? null,
        text: event.note ?? null,
      });
    }
  };

  for (const [position, event] of events.entries()) {
    const index = position + 1;
    switch (event.type) {
      case "phase.marked":
        items.push({ type: "phase", index, at: event.at, phase: event.phase });
        break;
      case "task.added":
        if (!owners.has(event.task)) owners.set(event.task, event.owner);
        break;
      case "task.status":
        if (owners.has(event.task)) onStatus(event, index);
        break;
      case "agent.dispatched": {
        const key = `${event.agent}#${event.attempt}`;
        if (attempts.has(key)) break;
        attempts.set(key, { dispatched: event, lastMessage: null });
        const { sent } = event;
        items.push({
          type: "message",
          index,
          at: event.at,
          from: "host",
          to: event.role,
          task: event.task,
          agent: event.agent,
          attempt: event.attempt,
          kind: event.kind,
          text: sent
            ? relativeText(sent.excerpt, agentWorktree(snapshot, event.agent))
            : null,
          complete: sent !== undefined && sent.excerpt.length >= sent.chars,
          took_ms: null,
          status: null,
        });
        break;
      }
      case "agent.activity": {
        const attempt = attempts.get(`${event.agent}#${event.attempt}`);
        if (attempt && event.kind === "message")
          attempt.lastMessage = event.detail ?? event.summary;
        break;
      }
      case "agent.exited": {
        const attempt = attempts.get(`${event.agent}#${event.attempt}`);
        if (!attempt) break;
        const text = event.reply?.excerpt ?? attempt.lastMessage;
        items.push({
          type: "message",
          index,
          at: event.at,
          from: attempt.dispatched.role,
          to: "host",
          task: attempt.dispatched.task,
          agent: event.agent,
          attempt: event.attempt,
          kind: attempt.dispatched.kind,
          text:
            text === null
              ? null
              : relativeText(text, agentWorktree(snapshot, event.agent)),
          // A log without `reply` may have a shortened message; its file has the whole one.
          complete:
            event.reply !== undefined &&
            event.reply.excerpt.length >= event.reply.chars,
          took_ms: Date.parse(event.at) - Date.parse(attempt.dispatched.at),
          status: event.status === "failed" ? "failed" : null,
        });
        break;
      }
    }
  }
  return items;
}
