import { afterEach, describe, expect, it, vi } from "vitest";
import { frameLoader, snapshotFrame } from "../board-ui/lib/replay.js";
import { buildRunDetail } from "../src/board/model.js";
import type { ReplayLog } from "../src/board/types.js";
import { eventSchema, type RunEvent } from "../src/events/schema.js";

function at(second: number): string {
  return new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString();
}

function added(task: string, second: number): RunEvent {
  return eventSchema.parse({
    source: "host",
    type: "task.added",
    task,
    title: `Task ${task}`,
    owner: "host",
    after: [],
    run: "demo",
    at: at(second),
  });
}

function done(task: string, second: number): RunEvent {
  return eventSchema.parse({
    source: "host",
    type: "task.status",
    task,
    status: "done",
    run: "demo",
    at: at(second),
  });
}

const log: ReplayLog = {
  id: "demo",
  project: "project",
  events: [added("plan", 1), added("build", 2), done("plan", 3)],
  run: null,
  run_error: null,
  malformed_lines: 0,
  files: [],
  requirement_title: null,
  host_interrupted: false,
};

describe("board replay frames", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("computes each frame from the embedded log as the server does", async () => {
    const load = frameLoader("demo", { demo: log });
    for (let until = 0; until <= log.events.length; until++) {
      const frame = await load(until);
      expect(frame).toEqual(buildRunDetail(log, { until }));
      expect(frame).toEqual(snapshotFrame(log, until));
    }
    expect((await load(1)).tasks.map((task) => task.id)).toEqual(["plan"]);
  });

  it("never asks a server for a frame in a static export", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await frameLoader("demo", { demo: log })(2);
    await expect(frameLoader("other", { demo: log })(1)).rejects.toThrow(
      "no replay",
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it("fetches frames from the board server on the live board", async () => {
    const detail = buildRunDetail(log, { until: 2 });
    const fetch = vi.fn(async () => new Response(JSON.stringify(detail)));
    vi.stubGlobal("fetch", fetch);
    expect(await frameLoader("demo run", null)(2)).toEqual(detail);
    expect(fetch).toHaveBeenCalledWith("/api/runs/demo%20run?until=2");
  });
});
