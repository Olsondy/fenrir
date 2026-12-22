import type {
  AgentLane,
  MessageText,
  TalkItem,
  TalkMessage,
} from "../../src/board/types.js";
import { isLiveLane } from "./dock.js";

export type MessageSide = "sent" | "reply";
/** Loads one whole message; absent in a static export, which holds only the excerpts. */
export type LoadMessage = (
  agent: string,
  attempt: number,
  side: MessageSide,
) => Promise<MessageText>;

export function messageLoader(runId: string): LoadMessage {
  return async (agent, attempt, side) => {
    const query = new URLSearchParams({ agent, attempt: `${attempt}`, side });
    const response = await fetch(
      `/api/runs/${encodeURIComponent(runId)}/message?${query}`,
    );
    if (!response.ok) throw new Error(`Message request: ${response.status}`);
    return (await response.json()) as MessageText;
  };
}

export function sideOf(message: TalkMessage): MessageSide {
  return message.from === "host" ? "sent" : "reply";
}

/** Everyone the host exchanged messages with, in order of appearance. */
export function participants(talk: readonly TalkItem[]): string[] {
  const names = talk.flatMap((item) =>
    item.type === "message" ? [item.from, item.to] : [],
  );
  return [...new Set(names)].filter((name) => name !== "host");
}

/** The items shown for one participant; null shows all. */
export function talkWith(
  talk: readonly TalkItem[],
  who: string | null,
): TalkItem[] {
  return talk.filter(
    (item) =>
      who === null ||
      (item.type === "message"
        ? item.from === who || item.to === who
        : item.type === "judgment" && item.who === who),
  );
}

export function liveLanes(
  lanes: readonly AgentLane[],
  who: string | null = null,
): AgentLane[] {
  return lanes.filter(
    (lane) => isLiveLane(lane) && (who === null || lane.role === who),
  );
}

const previewLines = 3;
const previewChars = 180;

/** Text without its leading Markdown title, which repeats the task title above it. */
export function messageBody(text: string): string {
  return text
    .trim()
    .replace(/^# .*(\r?\n|$)/, "")
    .trim();
}

/** The first lines that say something, and whether that leaves anything out. */
export function preview(body: string): { text: string; cut: boolean } {
  const lines = body.split(/\r?\n/).filter((line) => line.trim());
  const said = lines.filter((line) => !/^(#+ |```)/.test(line));
  return {
    text: said.slice(0, previewLines).join("\n"),
    cut: lines.length > previewLines || body.length > previewChars,
  };
}

export type Block =
  | { kind: "code"; text: string }
  | { kind: "heading" | "bullet" | "line"; text: string; indent: number }
  | { kind: "gap" };

/** The few Markdown marks agents use: headings, bullets and code fences. */
export function blocks(text: string): Block[] {
  const out: Block[] = [];
  let code: string[] | null = null;
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*```/.test(line)) {
      if (code) out.push({ kind: "code", text: code.join("\n") });
      code = code ? null : [];
      continue;
    }
    if (code) {
      code.push(line);
      continue;
    }
    const heading = /^#+ (.*)/.exec(line);
    const bullet = /^(\s*)[-*] (.*)/.exec(line);
    if (heading)
      out.push({ kind: "heading", text: heading[1] ?? "", indent: 0 });
    else if (bullet)
      out.push({
        kind: "bullet",
        text: bullet[2] ?? "",
        indent: bullet[1]?.length ?? 0,
      });
    else if (line.trim()) out.push({ kind: "line", text: line, indent: 0 });
    else out.push({ kind: "gap" });
  }
  // An unclosed fence, as in an excerpt, still shows its code.
  if (code?.length) out.push({ kind: "code", text: code.join("\n") });
  return out;
}
