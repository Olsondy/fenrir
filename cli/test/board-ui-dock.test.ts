import { describe, expect, it } from "vitest";
import {
  contextMeter,
  dockCloseTask,
  dockSelectTask,
  dockSetOpen,
  initialDockState,
  isLiveLane,
  readDockPref,
  sortLanes,
  summarizeLanes,
  writeDockPref,
} from "../board-ui/lib/dock.js";
import type { AgentLane } from "../src/board/types.js";

const lane = (
  key: string,
  status: AgentLane["status"],
  at: string,
  usage: AgentLane["usage"] = null,
): AgentLane =>
  ({
    key,
    status,
    dispatched_at: at,
    started_at: null,
    effort: null,
    usage,
  }) as AgentLane;

describe("agent dock logic", () => {
  it("restores an auto-opened dock and preserves manual choices", () => {
    const closed = initialDockState(false);
    const selected = dockSelectTask(closed, "a");
    expect(selected).toEqual({
      open: true,
      userOpen: false,
      autoOpened: true,
      selectedTaskId: "a",
    });
    expect(dockSelectTask(selected, "b").autoOpened).toBe(true);
    expect(dockCloseTask(selected)).toEqual(closed);
    const manual = dockSelectTask(dockSetOpen(closed, true), "a");
    expect(dockCloseTask(manual)).toEqual(initialDockState(true));
    expect(dockSetOpen(manual, false)).toEqual({
      ...closed,
      selectedTaskId: "a",
    });
    expect(closed).toEqual(initialDockState(false));
  });
  it("handles missing, available and failing storage", () => {
    expect(readDockPref({ getItem: () => null })).toBe(false);
    expect(readDockPref({ getItem: () => "true" })).toBe(true);
    expect(
      readDockPref({
        getItem: () => {
          throw new Error();
        },
      }),
    ).toBe(false);
    let value = "";
    writeDockPref(true, {
      setItem: (_key, v) => {
        value = v;
      },
    });
    expect(value).toBe("true");
    expect(() =>
      writeDockPref(false, {
        setItem: () => {
          throw new Error();
        },
      }),
    ).not.toThrow();
  });
  it("sorts live lanes by start or dispatch time, breaking ties in reverse input order", () => {
    const lanes = [
      lane("done", "succeeded", "2026-04"),
      lane("a", "running", "2026-01"),
      lane("b", "starting", "2026-02"),
      { ...lane("c", "running", "2026-01"), started_at: "2026-02" },
      lane("failed", "failed", "2026-03"),
    ];
    expect(sortLanes(lanes).map((l) => l.key)).toEqual([
      "c",
      "b",
      "a",
      "done",
      "failed",
    ]);
    expect(lanes[0]?.key).toBe("done");
    expect(isLiveLane(lanes[0] as AgentLane)).toBe(false);
  });
  it("aggregates reported fields and rejects mixed costs", () => {
    const a = lane("a", "running", "", {
      input_tokens: 0,
      cost: { amount: 2, currency: "USD" },
    });
    const b = lane("b", "failed", "", {
      input_tokens: 3,
      output_tokens: 5,
      cost: { amount: 1, currency: "USD" },
    });
    expect(summarizeLanes([a, b])).toEqual({
      live: 1,
      total: 2,
      input_tokens: 3,
      output_tokens: 5,
      cost: { amount: 3, currency: "USD" },
    });
    expect(summarizeLanes([lane("c", "starting", "")])).toEqual({
      live: 1,
      total: 1,
      input_tokens: undefined,
      output_tokens: undefined,
      cost: undefined,
    });
    expect(
      summarizeLanes([
        a,
        b,
        lane("c", "failed", "", { cost: { amount: 4, currency: "EUR" } }),
      ]).cost,
    ).toBeUndefined();
  });
  it("requires both context fields and rounds and clamps percentages", () => {
    expect(contextMeter(null)).toBeNull();
    expect(contextMeter({ context_used: 1 })).toBeNull();
    expect(contextMeter({ context_size: 10 })).toBeNull();
    expect(contextMeter({ context_used: 0, context_size: 0 })).toBeNull();
    expect(contextMeter({ context_used: 0, context_size: 10 })).toEqual({
      used: 0,
      size: 10,
      percent: 0,
    });
    expect(contextMeter({ context_used: 2, context_size: 3 })?.percent).toBe(
      67,
    );
    expect(contextMeter({ context_used: 11, context_size: 10 })?.percent).toBe(
      100,
    );
    expect(contextMeter({ context_used: -1, context_size: 10 })?.percent).toBe(
      0,
    );
  });
});
