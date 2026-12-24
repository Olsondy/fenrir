import { describe, expect, it } from "vitest";
import {
  cardStatus,
  cardTarget,
  doneCards,
  hostLine,
  runHeading,
  waitingKey,
} from "../board-ui/lib/tracking.js";
import type { BoardOverview, TrackingCard } from "../src/board/types.js";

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
    error: null,
  },
});

const card = (patch: Partial<TrackingCard>): TrackingCard => ({
  key: "issue:1",
  column: "todo",
  title: "Example",
  waiting: false,
  waiting_items: [],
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
  updated_at: null,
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
  it("shows the host's state, with its cost only when one is reported", () => {
    const host = {
      state: "working" as const,
      note: null,
      turns: 2,
      model: null,
      effort: null,
      context_used: null,
      usage: null,
    };
    const t = (key: string) => key;
    expect(hostLine(host, t)).toBe("host.working");
    expect(
      hostLine(
        {
          ...host,
          state: "blocked",
          usage: { cost: { amount: 1.8, currency: "USD" } },
        },
        t,
      ),
    ).toBe("host.blocked · $1.80");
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
