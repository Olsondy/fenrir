import { describe, expect, it } from "vitest";
import { GEO } from "../board-ui/flow/layout.js";
import {
  computeGraphScale,
  findLiveScrollTarget,
  MIN_GRAPH_SCALE,
} from "../board-ui/flow/viewport.js";
import type { BoardTask } from "../src/board/types.js";

const task = (id: string, status: BoardTask["status"]): BoardTask =>
  ({ id, status }) as BoardTask;
const pos = new Map([
  ["a", { x: 0, y: 0 }],
  ["b", { x: 500, y: 0 }],
  ["c", { x: 1800, y: 0 }],
]);

describe("graph viewport", () => {
  it("fits within bounds and handles invalid widths", () => {
    expect(computeGraphScale(1000, 900)).toBe(0.9);
    expect(computeGraphScale(1000, 200)).toBe(MIN_GRAPH_SCALE);
    expect(computeGraphScale(1000, 200, 0.5)).toBe(0.5);
    expect(computeGraphScale(100, 200)).toBe(1);
    expect(computeGraphScale(0, 200)).toBe(1);
    expect(computeGraphScale(100, -1)).toBe(1);
  });
  it("selects each priority in turn and the first task within a priority", () => {
    const statuses: BoardTask["status"][] = [
      "waiting-user",
      "running",
      "rework",
      "checking",
    ];
    for (let i = 0; i < statuses.length; i++) {
      const tasks = statuses.map((status, n) =>
        task(n === i ? "b" : "a", n < i ? "done" : status),
      );
      tasks.push(task("c", statuses[i] ?? "done"));
      expect(findLiveScrollTarget(tasks, pos, 1, 400, 2000)).toBe(
        500 + GEO.W / 2 - 200,
      );
    }
  });
  it("centers scaled nodes and clamps both ends, or returns null", () => {
    expect(
      findLiveScrollTarget([task("b", "running")], pos, 0.75, 400, 2000),
    ).toBe((500 + GEO.W / 2) * 0.75 - 200);
    expect(
      findLiveScrollTarget([task("a", "running")], pos, 1, 400, 2000),
    ).toBe(0);
    expect(
      findLiveScrollTarget([task("c", "running")], pos, 1, 400, 2000),
    ).toBe(1600);
    expect(
      findLiveScrollTarget([task("a", "done")], pos, 1, 400, 2000),
    ).toBeNull();
    expect(
      findLiveScrollTarget([task("missing", "running")], pos, 1, 400, 2000),
    ).toBeNull();
    expect(
      findLiveScrollTarget([task("a", "running")], pos, 1, 2000, 2000),
    ).toBeNull();
  });
});
