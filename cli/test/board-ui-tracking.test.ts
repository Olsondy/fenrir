import { describe, expect, it } from "vitest";
import { translator } from "../board-ui/lib/i18n.js";
import {
  cardLane,
  cardStatus,
  cardTarget,
  describeSub,
  doneCards,
  fitLabels,
  hostCost,
  placeTip,
  runCost,
  runHeading,
  subBlockedBy,
  subLines,
  subNumber,
  subStrip,
  subTarget,
  subTitle,
  subWorker,
  waitingKey,
} from "../board-ui/lib/tracking.js";
import type {
  BoardOverview,
  RunDetail,
  RunLaneSummary,
  SubTicketSummary,
  TrackingCard,
} from "../src/board/types.js";
import type { RunUsage } from "../src/events/usage.js";

const overview = (
  columns: Partial<BoardOverview["tracking"]["columns"]>,
): BoardOverview => ({
  generated_at: "2026-01-01T00:00:00Z",
  project: "demo",
  current_run: null,
  runs: [],
  specs: [],
  loose: [],
  tracker: { state: "ok", repo: "example/repo", synced_at: null, error: null },
  tracking: {
    counts: { todo: 0, in_progress: 0, waiting: 0, done: 0 },
    columns: {
      todo: [],
      plan: [],
      build: [],
      review: [],
      ship: [],
      done: [],
      ...columns,
    },
  },
  roles_config: {
    status: "missing",
    path: null,
    legacy: false,
    revision: null,
    roles: [],
    host: null,
    settings: null,
    error: null,
  },
});

const card = (patch: Partial<TrackingCard>): TrackingCard => ({
  key: "issue:1",
  column: "todo",
  title: "Example",
  waiting: false,
  waiting_items: [],
  labels: [],
  issues: [
    {
      number: 1,
      title: "Example",
      url: "https://github.com/example/repo/issues/1",
      state: "open",
    },
  ],
  run: null,
  spec: null,
  sub_tickets: [],
  updated_at: null,
  ...patch,
});
const lane = (patch: Partial<RunLaneSummary> = {}): RunLaneSummary => ({
  role: "worker",
  kind: "codex",
  model: "example-model",
  effort: "high",
  model_source: "config",
  status: "running",
  started_at: null,
  ...patch,
});
const sub = (
  number: number,
  status: SubTicketSummary["status"],
  patch: Partial<SubTicketSummary> = {},
): SubTicketSummary => ({
  id: `t${number}`,
  number,
  url: null,
  title: `Garden part ${number}: bed ${number}`,
  status,
  after: [],
  lane: null,
  ...patch,
});
describe("tracking cards", () => {
  it("uses safe external links and a planned status for issues", () => {
    expect(cardTarget(card({}))).toBe(
      "https://github.com/example/repo/issues/1",
    );
    expect(cardStatus(card({}))).toBe("planned");
    expect(
      cardTarget(
        card({
          issues: [
            {
              number: 1,
              title: null,
              url: "https://example.com",
              state: "closed",
            },
          ],
        }),
      ),
    ).toBeNull();
  });
  it("maps runs and waiting confirmation", () => {
    const c = card({
      run: {
        id: "example",
        status: "active",
        phase: "signoff",
      } as TrackingCard["run"],
    });
    expect(cardTarget(c)).toBe("#run=example");
    expect(cardStatus(c)).toBe("running");
    expect(waitingKey(c)).toBe("waitConfirm");
  });
  it("shows the host's cost only when one is reported", () => {
    const host = {
      state: "working" as const,
      note: null,
      turns: 2,
      model: null,
      effort: null,
      context_used: null,
      usage: null,
    };
    expect(hostCost(host)).toBeNull();
    expect(hostCost({ ...host, usage: { input_tokens: 5 } })).toBeNull();
    expect(
      hostCost({ ...host, usage: { cost: { amount: 1.8, currency: "USD" } } }),
    ).toBe("$1.80");
  });
  it("shows the run's cost, as a lower bound when an agent reports none", () => {
    const usd = (amount: number) => ({
      input_tokens: 5,
      cost: { amount, currency: "USD" },
    });
    const detail = (
      total: RunUsage | null,
      host: RunUsage | null,
      ...lanes: (RunUsage | null)[]
    ) =>
      ({
        summary: { usage: total, host: host && { usage: host } },
        lanes: lanes.map((usage) => ({ usage })),
      }) as RunDetail;
    // An agent that has not reported anything yet says nothing about the cost.
    expect(runCost(detail(usd(3), usd(2), usd(1), null))).toEqual({
      amount: "$3.00",
      partial: false,
    });
    expect(runCost(detail(usd(2), usd(2), { input_tokens: 5 }))).toEqual({
      amount: "$2.00",
      partial: true,
    });
    expect(runCost(detail(usd(1), { input_tokens: 5 }, usd(1)))).toEqual({
      amount: "$1.00",
      partial: true,
    });
    expect(
      runCost(detail({ input_tokens: 5 }, null, { input_tokens: 5 })),
    ).toBeNull();
    expect(runCost(detail(null, null))).toBeNull();
  });
  it("fits labels into one line and keeps room for the counter", () => {
    expect(fitLabels([], 100)).toBe(0);
    expect(fitLabels([40, 40], 84)).toBe(2);
    expect(fitLabels([40, 40], 83)).toBe(1);
    expect(fitLabels([40, 40, 40], 116)).toBe(2);
    expect(fitLabels([40, 40, 40], 115)).toBe(1);
    expect(fitLabels([200, 40], 100)).toBe(1);
  });
  it("limits done cards until expanded", () => {
    const cards = [1, 2, 3, 4, 5, 6, 7];
    expect(doneCards(cards, false)).toHaveLength(6);
    expect(doneCards(cards, true)).toEqual(cards);
  });
  it("derives run headings from the tracking card", () => {
    const recorded = overview({
      build: [card({ key: "run:recorded", title: "Recorded requirement" })],
    });
    expect(runHeading(recorded, "recorded", "Summary title")).toEqual({
      title: "Recorded requirement",
      numbers: [1],
    });
    const linked = overview({
      review: [
        card({
          key: "run:linked",
          title: "Choose and show the model per role",
          issues: [
            { number: 33, title: null, url: null, state: null },
            { number: 37, title: null, url: null, state: null },
          ],
        }),
      ],
    });
    expect(runHeading(linked, "linked")).toEqual({
      title: "Choose and show the model per role",
      numbers: [33, 37],
    });
    expect(runHeading(overview({}), "missing", "Recorded title")).toEqual({
      title: "Recorded title",
      numbers: [],
    });
    expect(runHeading(overview({}), "missing")).toEqual({
      title: "missing",
      numbers: [],
    });
  });
});

describe("sub-tickets on a card", () => {
  const ids = (subs: SubTicketSummary[]) => subs.map((item) => item.id);
  it("leaves out the beginning that all titles share", () => {
    const parts = [sub(1, "done"), sub(12, "planned")];
    expect(parts.map((item) => subTitle(parts, item))).toEqual([
      "bed 1",
      "bed 12",
    ]);
    const mixed = [sub(1, "done"), sub(2, "done", { title: "Water: pump" })];
    expect(subTitle(mixed, mixed[1] as SubTicketSummary)).toBe("Water: pump");
    const plain = [sub(1, "done"), sub(2, "done", { title: "Fence" })];
    expect(subTitle(plain, plain[0] as SubTicketSummary)).toBe(
      "Garden part 1: bed 1",
    );
    const single = sub(1, "done");
    expect(subTitle([single], single)).toBe("Garden part 1: bed 1");
  });
  it("is blocked only while it has not started and waits for a failed one", () => {
    const failed = sub(1, "failed"),
      waits = sub(2, "planned", { after: ["t1"] }),
      runs = sub(3, "running", { after: ["t1"] }),
      free = sub(4, "planned", { after: ["t3", "elsewhere"] }),
      subs = [failed, waits, runs, free];
    expect(subs.map((item) => subBlockedBy(subs, item)?.id)).toEqual([
      undefined,
      "t1",
      undefined,
      undefined,
    ]);
  });
  it("folds the done ones and lists four of many until opened", () => {
    const six = [1, 2, 3, 4, 5, 6].map((n) => sub(n, n < 4 ? "done" : "ready"));
    expect(subStrip(six, false)).toEqual({ folded: 0, shown: six });
    expect(subLines(six, false)).toEqual(six);
    const many = [
      sub(1, "done"),
      sub(2, "running"),
      sub(3, "done"),
      sub(4, "rework"),
      sub(5, "checking"),
      sub(6, "planned", { after: ["t9"] }),
      sub(7, "waiting-user"),
      sub(8, "planned"),
      sub(9, "failed"),
    ];
    expect(subStrip(many, false).folded).toBe(2);
    expect(ids(subStrip(many, false).shown)).toEqual(
      ids(many.filter((item) => item.status !== "done")),
    );
    expect(subStrip(many, true)).toEqual({ folded: 2, shown: many });
    expect(ids(subLines(many, false))).toEqual(["t9", "t7", "t4", "t2"]);
    expect(subLines(many, true)).toEqual(many);
    const calm = many.filter((item) => item.id !== "t4" && item.id !== "t2");
    expect(ids(subLines(calm, false))).toEqual(["t9", "t7", "t6"]);
    const one = many.map((item, i) =>
      i ? { ...item, status: "ready" } : item,
    );
    expect(subStrip(one as SubTicketSummary[], false).folded).toBe(0);
  });
  it("lists nothing once every one is done or dropped", () => {
    expect(subLines([sub(1, "done"), sub(2, "dropped")], true)).toEqual([]);
  });
  it("describes a sub-ticket by number, status, and what it waits for or who works on it", () => {
    const subs = [
        sub(1, "failed", { lane: lane({ status: "failed" }) }),
        sub(2, "running", { lane: lane({ model: null }) }),
        sub(3, "planned", { after: ["t1", "t2"] }),
        sub(4, "done", { lane: lane({ status: "succeeded" }) }),
      ],
      detail = (lang: "en" | "zh") =>
        subs.map((item) => describeSub(subs, item, translator(lang)).detail);
    expect(detail("en")).toEqual([
      "Failed · worker · codex · example-model · high",
      "Running · worker · codex · high",
      "Planned · waits for #1 (failed), #2",
      "Done",
    ]);
    expect(detail("zh")[2]).toBe("未开始 · 等待 #1（失败）、#2");
    expect(
      describeSub(subs, subs[0] as SubTicketSummary, translator("en")).head,
    ).toBe("#1 Garden part 1: bed 1");
    const local = subs.map((item) => ({ ...item, number: null }));
    expect(local.map((item) => subNumber(local, item))).toEqual([
      "1",
      "2",
      "3",
      "4",
    ]);
    expect(
      describeSub(local, local[2] as SubTicketSummary, translator("en")),
    ).toEqual({
      head: "3 Garden part 3: bed 3",
      detail: "Planned · waits for 1 (failed), 2",
    });
  });
  it("names the worker without repeating the agent in the model", () => {
    expect(
      ["codex/example-model", "example-model", "other/example-model", null].map(
        (model) => subWorker(lane({ model })),
      ),
    ).toEqual([
      "worker · codex · example-model",
      "worker · codex · example-model",
      "worker · codex · other/example-model",
      "worker · codex",
    ]);
  });
  it("opens in the run, else in the spec, with the id encoded", () => {
    const run = { id: "garden" } as TrackingCard["run"],
      spec = { number: 7 } as TrackingCard["spec"];
    expect(subTarget(card({ run, spec }), sub(1, "done", { id: "a&b" }))).toBe(
      "#run=garden&task=a%26b",
    );
    expect(subTarget(card({ spec }), sub(8, "done", { id: "#8" }))).toBe(
      "#spec=7&task=%238",
    );
  });
  it("shows the agent line only for an agent that works on no sub-ticket", () => {
    const shown = (latest: RunLaneSummary, subs: SubTicketSummary[]) =>
      cardLane(
        card({
          run: { latest_lane: latest } as TrackingCard["run"],
          sub_tickets: subs,
        }),
      )?.role;
    const reviewer = lane({ role: "reviewer" }),
      ended = lane({ role: "reviewer", status: "succeeded" }),
      done = sub(1, "done", { lane: lane({ status: "succeeded" }) });
    expect(shown(ended, [])).toBe("reviewer");
    expect(shown(reviewer, [done])).toBe("reviewer");
    expect(shown({ ...reviewer, status: "starting" }, [done])).toBe("reviewer");
    expect(shown(ended, [done])).toBeUndefined();
    expect(
      shown(reviewer, [done, sub(2, "running", { lane: lane() })]),
    ).toBeUndefined();
  });
  it("places the tooltip outside the area and inside the window", () => {
    const tip = { width: 200, height: 40 },
      view = { width: 800, height: 600 },
      at = (top: number, bottom: number, left = 100) => ({ left, top, bottom });
    expect(placeTip(at(110, 130), at(100, 200), tip, view)).toEqual({
      left: 100,
      top: 208,
    });
    expect(placeTip(at(510, 530), at(500, 590), tip, view).top).toBe(452);
    // Neither side of a tall area has room: next to the element.
    expect(placeTip(at(300, 320), at(10, 595), tip, view).top).toBe(328);
    expect(placeTip(at(110, 130, 780), at(100, 200), tip, view).left).toBe(588);
    expect(placeTip(at(110, 130, -30), at(100, 200), tip, view).left).toBe(8);
  });
});
