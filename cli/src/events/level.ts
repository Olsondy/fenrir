import type { RunEvent, RunLevel } from "./schema.js";

/** The latest recorded level in log order; an omitted level leaves it unchanged. */
export function runLevel(events: readonly RunEvent[]): RunLevel | null {
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index];
    if (
      event &&
      (event.type === "host.started" || event.type === "phase.marked") &&
      event.level !== undefined
    )
      return event.level;
  }
  return null;
}
