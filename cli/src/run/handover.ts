import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { RunEvent } from "../events/schema.js";
import { projectFile } from "./store.js";

const unavailable = "This message is not available.";

/** Only message files in this run are inputs; vendor homes are never inspected. */
async function message(
  directory: string,
  record: { file: string; start?: number; end?: number } | undefined,
): Promise<string> {
  if (!record) return unavailable;
  try {
    const text = await readFile(projectFile(directory, record.file), "utf8");
    if (record.start === undefined) return text;
    if (
      record.end === undefined ||
      record.start > record.end ||
      record.end > text.length
    )
      return unavailable;
    return text.slice(record.start, record.end);
  } catch {
    return unavailable;
  }
}

/** Rebuild original prompts and replies, excluding earlier wrappers and diffs. */
export async function buildHandover(
  directory: string,
  events: readonly RunEvent[],
  agent: string,
  attempts: number,
): Promise<string> {
  const messages: {
    attempt: number;
    kind: "prompt" | "reply";
    text: string;
  }[] = [];
  const own = events.filter(
    (event) => "agent" in event && event.agent === agent,
  );
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const sent = own.find(
      (event) => event.type === "agent.dispatched" && event.attempt === attempt,
    );
    const reply = own.find(
      (event) => event.type === "agent.exited" && event.attempt === attempt,
    );
    messages.push(
      {
        attempt,
        kind: "prompt",
        text: await message(
          join(directory, "messages"),
          sent?.type === "agent.dispatched" ? sent.sent : undefined,
        ),
      },
      {
        attempt,
        kind: "reply",
        text: await message(
          join(directory, "messages"),
          reply?.type === "agent.exited" ? reply.reply : undefined,
        ),
      },
    );
  }
  let delimiter = "<<<FENRIR_HISTORY>>>";
  while (messages.some(({ text }) => text.includes(delimiter))) {
    delimiter = `<${delimiter}>`;
  }
  return [
    "The earlier session cannot be continued. Its earlier messages follow. The worktree holds the work done so far.",
    ...messages.map(
      ({ attempt, kind, text }) =>
        `${delimiter} Attempt ${attempt} ${kind}\n${text}\n${delimiter} End attempt ${attempt} ${kind}`,
    ),
    `${delimiter} New prompt follows`,
    "",
  ].join("\n\n");
}
