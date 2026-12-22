import { appendFile, mkdir, readFile } from "node:fs/promises";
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
 * Append one event as one write in append mode. Concurrent writers (monitors,
 * host commands) need no lock: each line lands whole at the end of the file.
 */
export async function appendEvent(
  root: string,
  run: string,
  event: NewEvent,
): Promise<void> {
  await appendEvents(root, run, [event]);
}

/** Validate all events before creating the run, then append them in one write. */
export async function appendEvents(
  root: string,
  run: string,
  events: readonly NewEvent[],
): Promise<void> {
  if (events.length === 0) return;
  const lines = events.map((event) => formatEvent(run, event)).join("");
  await mkdir(runDirectory(root, run), { recursive: true });
  await retryTransient(() =>
    appendFile(eventsFile(root, run), lines, { mode: 0o600 }),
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
