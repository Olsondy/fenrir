import { describe, expect, it } from "vitest";
import { runLevel } from "../src/events/level.js";
import { eventSchema, type RunEvent } from "../src/events/schema.js";

const envelope = { run: "garden", at: "2026-01-01T00:00:00.000Z" };

describe("run level", () => {
  it("parses legacy events without inventing a level", () => {
    const events = [
      eventSchema.parse({
        ...envelope,
        source: "cli",
        type: "host.started",
        branch: "feat/garden",
        resumed: false,
      }),
      eventSchema.parse({
        ...envelope,
        source: "host",
        type: "phase.marked",
        phase: "plan",
      }),
    ];
    expect(runLevel([])).toBeNull();
    expect(runLevel(events)).toBeNull();
    for (const event of events) expect(event).not.toHaveProperty("level");
  });

  it("uses the latest event with a level in log order and leaves input unchanged", () => {
    const events: RunEvent[] = [
      eventSchema.parse({
        ...envelope,
        source: "cli",
        type: "host.started",
        branch: "feat/garden",
        resumed: false,
        level: "light",
      }),
      eventSchema.parse({
        ...envelope,
        source: "host",
        type: "phase.marked",
        phase: "plan",
        level: "full",
      }),
      eventSchema.parse({
        ...envelope,
        source: "cli",
        type: "host.started",
        branch: "feat/garden",
        resumed: true,
      }),
    ];
    const before = structuredClone(events);
    expect(runLevel(Object.freeze(events))).toBe("full");
    expect(runLevel(events.slice(0, 1))).toBe("lite");
    expect(events).toEqual(before);
  });

  it.each(["host.started", "phase.marked"])(
    "rejects an invalid level on %s",
    (type) => {
      expect(
        eventSchema.safeParse({
          ...envelope,
          source: type === "host.started" ? "cli" : "host",
          type,
          branch: "feat/garden",
          resumed: false,
          phase: "plan",
          level: "quick",
        }).success,
      ).toBe(false);
    },
  );
});
