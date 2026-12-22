import { runDirectory } from "../run/store.js";
import { BoardFileError, readFileInside } from "./reader.js";
import { agentWorktree, relativeText } from "./relative.js";
import type { MessageText, RunSnapshot } from "./types.js";

export type MessageSide = "sent" | "reply";

/** The file holding one side of an attempt, named by the run's own records, never by the caller. */
function messageFile(
  snapshot: RunSnapshot,
  agent: string,
  attempt: number,
  side: MessageSide,
): string | null {
  for (const event of snapshot.events) {
    if (!("agent" in event)) continue;
    if (event.agent !== agent || event.attempt !== attempt) continue;
    if (side === "sent" && event.type === "agent.dispatched" && event.sent)
      return event.sent.file;
    if (side === "reply" && event.type === "agent.exited" && event.reply)
      return event.reply.file;
  }
  if (side === "sent") return null;
  // Logs from before `reply`: run.json names the file of the agent's latest attempt.
  const record = snapshot.run?.agents.find((entry) => entry.name === agent);
  return record && (record.attempt ?? 1) === attempt
    ? (record.final_message_file.split(/[\\/]/).at(-1) ?? null)
    : null;
}

/** The whole text the host sent to an attempt, in its parts, or the attempt's reply. */
export async function readMessage(
  root: string,
  snapshot: RunSnapshot,
  agent: string,
  attempt: number,
  side: MessageSide,
): Promise<MessageText> {
  const file = messageFile(snapshot, agent, attempt, side);
  if (!file) throw new BoardFileError(404);
  if (!/^[a-zA-Z0-9][\w.-]*$/.test(file)) throw new BoardFileError(403);
  const { content, truncated } = await readFileInside(
    `${runDirectory(root, snapshot.id)}/messages`,
    file,
  );
  const worktree = agentWorktree(snapshot, agent);
  const clean = (text: string) => relativeText(text, worktree).trim();
  if (side === "reply")
    return { text: clean(content), role: "", attached: "", truncated };
  const sent = snapshot.events.find(
    (event) =>
      event.type === "agent.dispatched" &&
      event.agent === agent &&
      event.attempt === attempt,
  );
  const { start, end } =
    sent?.type === "agent.dispatched" && sent.sent
      ? sent.sent
      : { start: 0, end: content.length };
  return {
    role: clean(content.slice(0, start)),
    text: clean(content.slice(start, end)),
    attached: clean(content.slice(end)),
    truncated,
  };
}
