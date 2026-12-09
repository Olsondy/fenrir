import { expect, it } from "vitest";
import { type BoardDataState, reduceBoard } from "../board-ui/lib/store.js";
import type { BoardOverview, RunDetail } from "../src/board/types.js";

it("tracks live updates and snapshots", () => {
  const route = { kind: "run", id: "demo" } as const;
  const overview = {
    runs: [{ id: "demo" }],
    specs: [],
  } as unknown as BoardOverview;
  const detail = { summary: { id: "demo" } } as unknown as RunDetail;
  const initial: BoardDataState = {
    overview: null,
    runDetail: null,
    specDetail: null,
    online: false,
    seen: false,
    liveTick: 0,
    isSnapshot: false,
  };
  const seen = reduceBoard(initial, {
    type: "overview",
    data: overview,
    route,
  });
  expect(seen.seen).toBe(true);
  const updated = reduceBoard(seen, { type: "run", data: detail });
  expect(updated.liveTick).toBe(1);
  expect(
    reduceBoard({ ...updated, online: true }, { type: "offline" }).online,
  ).toBe(false);
  const snapshot = reduceBoard(initial, {
    type: "snapshot",
    route,
    data: { overview, runs: { demo: detail }, specs: {} },
  });
  expect(snapshot.isSnapshot).toBe(true);
  expect(snapshot.runDetail).toBe(detail);
});
