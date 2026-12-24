import { describe, expect, it } from "vitest";
import { caption, flowSteps, replayCaption } from "../board-ui/flow/caption.js";
import {
  diffEffects,
  effectAttrs,
  graphState,
  stateKey,
} from "../board-ui/flow/effects.js";
import {
  arcGeometry,
  edgeGeometry,
  edgeState,
  flowDots,
  GEO,
  layout,
} from "../board-ui/flow/layout.js";
import { translator } from "../board-ui/lib/i18n.js";
import type { BoardTask, RunDetail } from "../src/board/types.js";

const task = (
  id: string,
  owner: string,
  after: string[],
  order: number,
): BoardTask =>
  ({
    id,
    title: id,
    owner,
    after,
    order,
    status: "planned",
    attempts: [],
    created_at: "2026-01-02",
  }) as unknown as BoardTask;
const detail = (tasks: BoardTask[]): RunDetail =>
  ({
    tasks,
    lanes: [],
    reworks: [],
    flow_steps: [],
    summary: {
      id: "demo",
      phase: "build",
      waiting: [],
      status: "active",
      counts: { total: tasks.length },
      updated_at: null,
    },
  }) as unknown as RunDetail;
describe("board flow", () => {
  it("moves dots at one speed along short and long lines", () => {
    const short = flowDots(edgeGeometry({ x: 0, y: 0 }, { x: 260, y: 0 }).d),
      long = flowDots("M0,0 L300,0 Q310,0 310,10 L310,300");
    expect(short.duration).toBeCloseTo((260 - 2 - GEO.W) / 45);
    expect(short.delays).toHaveLength(1);
    expect(long.duration).toBeCloseTo(610 / 45);
    expect(long.delays).toHaveLength(2);
    expect(Math.min(...long.delays)).toBeGreaterThan(-long.duration);
  });
  it("keeps positions stable and places dependencies by depth", () => {
    const a = task("a", "host", [], 0),
      b = task("b", "worker", ["a"], 1),
      before = layout([a, b]);
    const after = layout([{ ...a, status: "done" }, b]);
    expect(after.pos).toEqual(before.pos);
    expect(before.pos.get("b")?.x ?? 0).toBeGreaterThan(
      before.pos.get("a")?.x ?? 0,
    );
    expect(before.laneOwners).toEqual(["host", "worker"]);
  });
  it("keeps first-column node effects and rework arcs inside the viewBox", () => {
    const a = task("a", "host", [], 0),
      b = task("b", "worker", ["a"], 1),
      c = task("c", "worker", ["b"], 2),
      graph = layout([a, b, c]),
      first = graph.pos.get("a"),
      second = graph.pos.get("c");
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    if (!first || !second) throw new Error("Missing node positions");
    for (const point of graph.pos.values()) {
      expect(point.x - 5 - 0.03 * (GEO.W + 10)).toBeGreaterThanOrEqual(0);
    }
    for (const [from, to] of [
      [first, second],
      [second, first],
    ] as const) {
      const xs = [
        ...arcGeometry(from, to).matchAll(/(-?\d+(?:\.\d+)?),-?\d+(?:\.\d+)?/g),
      ].map((match) => Number(match[1]));
      expect(xs.length).toBeGreaterThan(0);
      const min = Math.min(...xs),
        max = Math.max(...xs);
      expect(min - (max - min) * 0.03 - 1).toBeGreaterThanOrEqual(0);
    }
  });
  it("classifies edges and transitions", () => {
    const a = task("a", "host", [], 0),
      b = task("b", "worker", ["a"], 1),
      done = { ...a, status: "done" as const };
    expect(edgeState(done, { ...b, status: "running" }, new Map())).toBe(
      "live",
    );
    expect(edgeState(done, { ...b, status: "done" }, new Map())).toBe("done");
    expect(
      edgeState(
        { ...done, verdict: "passed", verdict_at: "2026-01-01" },
        b,
        new Map(),
      ),
    ).toBe("passed");
    expect(
      edgeState(
        { ...done, verdict: "needs_changes", verdict_at: "2026-01-01" },
        b,
        new Map(),
      ),
    ).toBe("returned");
    const previous = graphState(detail([a, b]));
    const d = detail([done, b]);
    d.reworks = [{ index: 3, at: "", from: "a", to: "b", note: null }];
    expect(diffEffects(previous, d, 1).items.map((x) => x.kind)).toEqual([
      "done",
      "arc",
    ]);
  });
  it("renders captions and ordered replay", () => {
    const d = detail([]),
      t = translator("en");
    d.summary.waiting = [{ id: "a", title: "Approve" }];
    expect(caption(d, 0, t).text).toContain("Approve");
    d.summary.waiting = [];
    d.summary.status = "done";
    expect(caption(d, 0, t).text).toContain("finished");
    d.flow_steps = [{ index: 1, at: "", type: "phase.marked", phase: "build" }];
    expect(flowSteps(d)[0]?.index).toBe(1);
    expect(replayCaption(d, 1, t, 0).text).toContain("Build");
  });
  it("calls the host by its display name, also while it works alone", () => {
    const d = detail([{ ...task("docs", "host", [], 0), status: "running" }]);
    expect(caption(d, 0, translator("zh")).text).toBe("Fenrir 正在处理：docs");
    expect(caption(d, 0, translator("en")).text).toBe(
      "Host is working on docs",
    );
  });
  it("shortens activity paths before truncating the caption", () => {
    const d = detail([]);
    d.lanes = [
      {
        role: "worker",
        kind: "codex",
        status: "running",
        activities: [
          {
            kind: "command",
            summary: `read /${"long/".repeat(30)}src/file.ts`,
          },
        ],
      },
    ] as RunDetail["lanes"];
    const text = caption(d, 0, translator("en")).text;
    expect(text).toContain("…/src/file.ts");
    expect(text).not.toContain("long/long");
  });
  it("keeps effect attributes tied to the running item's age", () => {
    const state = graphState(detail([task("a", "host", [], 0)]));
    expect(stateKey(state)).toContain("a");
    expect(
      effectAttrs(
        "body",
        [{ kind: "done", key: "a", start: 900, dur: 450 }],
        1000,
        "a",
        ["done"],
      ),
    ).toEqual({ class: "body fx-done", style: "--fx-delay:-100ms" });
    expect(effectAttrs("body", [], 1000, "a", ["done"])).toEqual({
      class: "body",
    });
  });
});
