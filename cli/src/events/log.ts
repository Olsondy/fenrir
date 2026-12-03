import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { retryTransient, runDirectory } from "../run/store.js";
import { eventSchema, type NewEvent, type RunEvent } from "./schema.js";

export const summaryLimit = 240;
export const detailLimit = 4096;

export function eventsFile(root: string, run: string): string {
  return join(runDirectory(root, run), "events.jsonl");
}

function shorten(value: string, limit: number): string {
  return value.length <= limit ? value : `${value.slice(0, limit - 1)}…`;
}

/** Bound agent-supplied text so one event stays one small write. */
function bounded(event: NewEvent): NewEvent {
  if (event.type !== "agent.activity") return event;
  const summary = shorten(
    event.summary.replace(/\s*\r?\n\s*/g, " "),
    summaryLimit,
  );
  const { detail, ...rest } = event;
  return detail?.trim()
    ? { ...rest, summary, detail: shorten(detail, detailLimit) }
    : { ...rest, summary };
}

export function formatEvent(
  run: string,
  event: NewEvent,
  at = new Date(),
): string {
  const line = eventSchema.parse({
    at: at.toISOString(),
    run,
    ...bounded(event),
  });
  return `${JSON.stringify(line)}\n`;
}

/**
 * The run's event log is local: it holds paths, commands and message text.
 * A `.gitignore` beside it keeps it out of Git in every track mode, including
 * when the run directory is copied into a worktree.
 */
async function prepareRunDirectory(root: string, run: string): Promise<void> {
  const directory = runDirectory(root, run);
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, ".gitignore"), "events.jsonl\n", {
    flag: "wx",
  }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "EEXIST") throw error;
  });
}

/**
 * Append one event as one write in append mode. Concurrent writers (monitors,
 * host commands) need no lock: each line lands whole at the end of the file.
 */
export async function appendEvent(
  root: string,
  run: string,
  event: NewEvent,
): Promise<void> {
  const line = formatEvent(run, event);
  await prepareRunDirectory(root, run);
  await retryTransient(() =>
    appendFile(eventsFile(root, run), line, { mode: 0o600 }),
  );
}

/** Every valid event in order; a torn or foreign line is skipped. */
export async function readEvents(
  root: string,
  run: string,
): Promise<RunEvent[]> {
  let content: string;
  try {
    content = await retryTransient(() =>
      readFile(eventsFile(root, run), "utf8"),
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  return content.split("\n").flatMap((line) => {
    if (!line.trim()) return [];
    try {
      const result = eventSchema.safeParse(JSON.parse(line));
      return result.success ? [result.data] : [];
    } catch {
      return [];
    }
  });
}
