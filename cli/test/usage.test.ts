import { describe, expect, it } from "vitest";
import { eventSchema, type RunEvent } from "../src/events/schema.js";
import {
  hostSessionUsage,
  hostUsage,
  sumUsage,
  usageBaseline,
} from "../src/events/usage.js";

function usageEvent(
  agent: string,
  attempt: number,
  usage: Record<string, unknown>,
): RunEvent {
  return eventSchema.parse({
    at: "2026-01-01T00:00:00.000Z",
    run: "example",
    source: "agent",
    type: "agent.usage",
    agent,
    attempt,
    usage,
  });
}

describe("usage totals", () => {
  it("adds counts that any usage reports and leaves unreported ones out", () => {
    expect(
      sumUsage([
        { input_tokens: 10, cached_input_tokens: 4 },
        { input_tokens: 5, reasoning_tokens: 2, context_used: 9 },
      ]),
    ).toEqual({
      input_tokens: 15,
      cached_input_tokens: 4,
      reasoning_tokens: 2,
    });
    expect(sumUsage([])).toBeNull();
    expect(sumUsage([{ context_size: 100 }])).toBeNull();
  });

  it("adds cost only within one currency", () => {
    const usd = { amount: 1, currency: "USD" };
    expect(sumUsage([{ cost: usd }, { cost: usd }])).toEqual({
      cost: { amount: 2, currency: "USD" },
    });
    expect(
      sumUsage([
        { output_tokens: 1, cost: usd },
        { cost: { amount: 3, currency: "credits" } },
      ]),
    ).toEqual({ output_tokens: 1 });
  });

  it("rejects an empty usage record", () => {
    expect(() => usageEvent("a", 1, {})).toThrow("at least one field");
  });
});

describe("resume baseline", () => {
  it("resets only the host session baseline at fresh starts and preserves run totals", () => {
    const envelope = {
      source: "cli" as const,
      run: "example",
      at: "2026-01-01T00:00:00.000Z",
    };
    const ended = (turn: number, cost: number): RunEvent => ({
      ...envelope,
      type: "host.turn_ended",
      turn,
      status: "succeeded",
      usage: { cost: { amount: cost, currency: "USD" } },
    });
    const old = ended(1, 1);
    const fresh: RunEvent = {
      ...envelope,
      type: "host.turn_started",
      turn: 2,
      fresh: true,
    };
    expect(hostSessionUsage([old])?.cost?.amount).toBe(1);
    expect(hostSessionUsage([old, fresh])).toBeUndefined();
    const events = [old, fresh, ended(2, 2), ended(3, 3)];
    expect(hostSessionUsage(events)?.cost?.amount).toBe(5);
    expect(hostUsage(events)?.cost?.amount).toBe(6);
  });
  const events = [
    usageEvent("a", 1, { input_tokens: 1 }),
    usageEvent("a", 1, {
      input_tokens: 10,
      cost: { amount: 1, currency: "USD" },
    }),
    usageEvent("a", 2, {
      input_tokens: 20,
      cost: { amount: 2, currency: "USD" },
    }),
    usageEvent("b", 1, { input_tokens: 100 }),
  ];

  it("is the sum of the agent's earlier attempts' latest usage", () => {
    expect(usageBaseline(events, "a", 3)).toEqual({
      input_tokens: 30,
      cost: { amount: 3, currency: "USD" },
    });
    expect(usageBaseline(events, "a", 2)).toEqual({
      input_tokens: 10,
      cost: { amount: 1, currency: "USD" },
    });
  });

  it("is absent for a first attempt or an agent without usage", () => {
    expect(usageBaseline(events, "a", 1)).toBeUndefined();
    expect(usageBaseline(events, "c", 2)).toBeUndefined();
  });
});
