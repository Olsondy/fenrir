import { describe, expect, it } from "vitest";
import { buildSpecDetail, type RawIssue } from "../src/board/tickets.js";
import {
  buildTrackingBoard,
  subIssuesOf,
  type TrackingInput,
} from "../src/board/tracking.js";
import type {
  IssueRef,
  RunSummary,
  SpecSummary,
  SubTicketSummary,
  TaskCounts,
  TrackingBoard,
} from "../src/board/types.js";

const earlier = "2026-06-01T12:00:00.000Z";
const later = "2026-06-02T12:00:00.000Z";
const waiting = [{ id: "approve", title: "Approve garden plan" }];

function counts(): TaskCounts {
  return {
    total: 0,
    done: 0,
    open: 0,
    waiting_user: 0,
    running: 0,
    checking: 0,
    rework: 0,
    failed: 0,
    ready: 0,
    planned: 0,
    dropped: 0,
  };
}

function run(id: string, extra: Partial<RunSummary> = {}): RunSummary {
  return {
    id,
    level: null,
    title: null,
    requirement_title: null,
    issues: [],
    branches: [],
    status: "active",
    phase: "build",
    counts: counts(),
    active_agents: 0,
    lanes: 0,
    waiting: [],
    updated_at: earlier,
    started_at: earlier,
    latest_lane: null,
    sub_tickets: [],
    host: null,
    warnings: [],
    usage: null,
    ...extra,
  };
}

function issue(number: number, extra: Partial<IssueRef> = {}): IssueRef {
  return {
    number,
    title: `Garden issue ${number}`,
    url: `https://github.com/acme/garden/issues/${number}`,
    state: "open",
    labels: [],
    updated_at: earlier,
    closed_at: null,
    prs: [],
    ...extra,
  };
}

function spec(number: number, extra: Partial<SpecSummary> = {}): SpecSummary {
  return {
    number,
    title: `Garden spec ${number}`,
    url: `https://github.com/acme/garden/issues/${number}`,
    state: "open",
    status: "idle",
    labels: [],
    progress: { done: 0, total: 1 },
    counts: counts(),
    waiting: [],
    updated_at: earlier,
    closed_at: null,
    prs: [],
    ...extra,
  };
}

function board(extra: Partial<TrackingInput> = {}) {
  return buildTrackingBoard({
    runs: [],
    specs: [],
    issues: [],
    subIssues: [],
    ...extra,
  });
}

function cards(result: TrackingBoard) {
  return Object.values(result.columns).flat();
}

function freeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    Object.freeze(value);
    for (const child of Object.values(value)) freeze(child);
  }
  return value;
}

function rawIssue(number: number, extra: Partial<RawIssue> = {}): RawIssue {
  return {
    number,
    title: `Garden task ${number}`,
    url: `https://github.com/acme/garden/issues/${number}`,
    state: "OPEN",
    stateReason: null,
    createdAt: earlier,
    updatedAt: earlier,
    closedAt: null,
    labels: [],
    assignees: [],
    blockedBy: [],
    prs: [],
    subIssues: [],
    subIssuesSummary: { total: 0, completed: 0 },
    ...extra,
  };
}

function subTicket(
  number: number | null,
  extra: Partial<SubTicketSummary> = {},
): SubTicketSummary {
  return {
    id: `task-${number}`,
    number,
    url:
      number === null
        ? null
        : `https://github.com/acme/garden/issues/${number}`,
    title: `Garden sub-ticket ${number}`,
    status: "ready",
    after: [],
    lane: null,
    ...extra,
  };
}

describe("tracking sub-tickets", () => {
  function inputForSpec(): TrackingInput {
    const detail = buildSpecDetail(
      rawIssue(10, {
        subIssues: [
          rawIssue(30, { labels: ["needs-info"] }),
          rawIssue(20, {
            blockedBy: [
              { number: 30, state: "OPEN", url: rawIssue(30).url },
              { number: 21, state: "OPEN", url: rawIssue(21).url },
              { number: 10, state: "OPEN", url: rawIssue(10).url },
            ],
            subIssues: [rawIssue(21)],
          }),
          rawIssue(11, {
            state: "CLOSED",
            url: "https://github.com/acme/tools/issues/11",
          }),
        ],
      }),
      new Map(),
    );
    // Graph order is authoritative even when the task array is sorted by status.
    const order = ["#30", "#20", "acme/tools#11", "#21"];
    for (const task of detail.tasks) task.order = order.indexOf(task.id);
    return {
      runs: [],
      specs: [detail.spec],
      issues: [],
      subIssues: subIssuesOf(new Map([[10, detail]])),
    };
  }

  it("shows direct spec children in graph order, including cross-repository children", () => {
    const input = inputForSpec();
    const result = buildTrackingBoard(input);
    expect(cards(result)[0]?.sub_tickets).toEqual([
      {
        id: "#30",
        number: 30,
        url: rawIssue(30).url,
        title: "Garden task 30",
        status: "waiting-user",
        after: [],
        lane: null,
      },
      {
        id: "#20",
        number: 20,
        url: rawIssue(20).url,
        title: "Garden task 20",
        status: "planned",
        after: ["#30"],
        lane: null,
      },
      {
        id: "acme/tools#11",
        number: 11,
        url: "https://github.com/acme/tools/issues/11",
        title: "Garden task 11",
        status: "done",
        after: [],
        lane: null,
      },
    ]);
    expect(result.counts).toEqual({
      todo: 1,
      in_progress: 0,
      waiting: 1,
      done: 0,
    });
  });

  it("falls back to spec children only for the run on the parent and prefers its recorded list", () => {
    const input = inputForSpec();
    const expected = cards(buildTrackingBoard(input))[0]?.sub_tickets;
    input.runs = [run("parent", { issues: [10] })];
    expect(cards(buildTrackingBoard(input))[0]?.sub_tickets).toEqual(expected);
    const recorded = [subTicket(45, { status: "running" })];
    input.runs = [run("parent", { issues: [10], sub_tickets: recorded })];
    expect(cards(buildTrackingBoard(input))[0]?.sub_tickets).toEqual(recorded);
    input.runs = [run("child", { issues: [20] })];
    const result = buildTrackingBoard(input);
    expect(result.columns.build[0]).toMatchObject({
      spec: { number: 10 },
      sub_tickets: [],
    });
    expect(result.columns.todo[0]).toMatchObject({
      key: "spec:10",
      sub_tickets: expected,
    });
  });

  it("does not attach a foreign child's spec to a same-number local run", () => {
    const input = inputForSpec();
    input.runs = [run("local", { issues: [11] })];
    expect(buildTrackingBoard(input).columns.build[0]).toMatchObject({
      spec: null,
      sub_tickets: [],
    });
  });

  it.each(["open", "closed"] as const)(
    "hides recorded %s orphan issues and specs from cards and counts",
    (state) => {
      const result = board({
        runs: [
          run("parent", {
            issues: [10],
            sub_tickets: [
              subTicket(11),
              subTicket(20),
              subTicket(99, { url: null }),
            ],
          }),
        ],
        issues: [
          issue(11, { state }),
          issue(99, { state, url: "" }),
          issue(12),
        ],
        specs: [spec(20, { state })],
      });
      expect(cards(result).map((card) => card.key)).toEqual([
        "issue:12",
        "run:parent",
      ]);
      expect(result.counts).toEqual({
        todo: 1,
        in_progress: 1,
        waiting: 0,
        done: 0,
      });
    },
  );

  it.each([true, false])(
    "does not hide a same-number local issue for a foreign sub-ticket (explicit repo: %s)",
    (explicit) => {
      const result = board({
        ...(explicit ? { repo: "ACME/GARDEN" } : {}),
        runs: [
          run("parent", {
            sub_tickets: [
              subTicket(11, { url: "https://github.com/acme/tools/issues/11" }),
            ],
          }),
        ],
        issues: [issue(11)],
      });
      expect(result.columns.todo.map((card) => card.key)).toEqual(["issue:11"]);
    },
  );

  it("falls back to numbers when the repository cannot be identified and keeps a sub-issue's own run", () => {
    const input = {
      runs: [run("parent", { sub_tickets: [subTicket(11)] })],
      issues: [issue(11, { url: "" })],
    };
    expect(board(input).columns.todo).toEqual([]);
    const result = board({
      ...input,
      runs: [...input.runs, run("child", { issues: [11] })],
    });
    expect(cards(result).map((card) => card.key)).toEqual([
      "run:child",
      "run:parent",
    ]);
  });

  it("returns no arrays shared with the input, including nested run/spec and sub-ticket data", () => {
    const input = inputForSpec();
    input.runs = [
      run("parent", {
        issues: [10],
        sub_tickets: [subTicket(11, { after: ["other"] })],
      }),
    ];
    freeze(input);
    const before = structuredClone(input);
    const result = buildTrackingBoard(input);
    const arrays = (value: unknown): unknown[] => {
      if (!value || typeof value !== "object") return [];
      return [
        ...(Array.isArray(value) ? [value] : []),
        ...Object.values(value).flatMap(arrays),
      ];
    };
    const originals = new Set(arrays(input));
    expect(arrays(result).some((array) => originals.has(array))).toBe(false);
    expect(input).toEqual(before);
    expect(buildTrackingBoard(input)).toEqual(result);
  });

  it("clears unsafe spec child URLs", () => {
    const detail = buildSpecDetail(
      rawIssue(10, {
        subIssues: [rawIssue(11, { url: "javascript:alert(1)" })],
      }),
      new Map(),
    );
    expect(
      cards(
        board({
          specs: [detail.spec],
          subIssues: subIssuesOf(new Map([[10, detail]])),
        }),
      )[0]?.sub_tickets[0]?.url,
    ).toBeNull();
  });
});

describe("buildTrackingBoard", () => {
  it("combines explicit issues into one run card, sorted and deduplicated", () => {
    const gardenRun = run("garden", { issues: [12, 11, 12] });
    const first = issue(11);
    const second = issue(12);
    const result = board({ runs: [gardenRun], issues: [second, first] });
    expect(cards(result)).toEqual([
      {
        key: "run:garden",
        column: "build",
        title: first.title,
        waiting: false,
        waiting_items: [],
        labels: [],
        issues: [first, second].map(({ number, title, url, state }) => ({
          number,
          title,
          url,
          state,
        })),
        run: gardenRun,
        spec: null,
        sub_tickets: [],
        updated_at: earlier,
      },
    ]);
  });

  it("falls back to every matching open or merged PR, excluding closed PRs and missing branches", () => {
    const issues = [
      issue(11, {
        prs: [{ number: 21, state: "merged", head_ref: "feat/garden" }],
      }),
      issue(12, {
        prs: [{ number: 22, state: "open", head_ref: "feat/garden" }],
      }),
      issue(13, {
        prs: [{ number: 23, state: "closed", head_ref: "feat/garden" }],
      }),
      issue(14, {
        prs: [{ number: 24, state: "open", head_ref: "feat/orchard" }],
      }),
      issue(15, { prs: [{ number: 25, state: "merged", head_ref: null }] }),
    ];
    const result = board({
      runs: [run("garden", { branches: ["feat/garden"] })],
      issues,
    });
    expect(
      result.columns.build[0]?.issues.map((entry) => entry.number),
    ).toEqual([11, 12]);
    expect(result.columns.todo.map((card) => card.key)).toEqual([
      "issue:13",
      "issue:14",
      "issue:15",
    ]);
  });

  it("uses explicit links instead of adding branch matches", () => {
    const result = board({
      runs: [run("garden", { issues: [11], branches: ["feat/garden"] })],
      issues: [
        issue(11),
        issue(12, {
          prs: [{ number: 22, state: "open", head_ref: "feat/garden" }],
        }),
      ],
    });
    expect(
      result.columns.build[0]?.issues.map((entry) => entry.number),
    ).toEqual([11]);
    expect(result.columns.todo[0]?.key).toBe("issue:12");
  });

  it.each(["Garden redesign", null])(
    "titles an unlinked run from its title (%s), else its id",
    (title) => {
      const result = board({ runs: [run("garden", { title })] });
      expect(cards(result)[0]).toMatchObject({
        key: "run:garden",
        title: title ?? "garden",
        issues: [],
      });
    },
  );

  it("shows labels on the open cards without a run only", () => {
    const labels = [{ name: "water", color: "0075ca" }];
    const result = board({
      runs: [run("one", { issues: [3] })],
      specs: [spec(1, { labels })],
      issues: [
        issue(2, { labels }),
        issue(3, { labels }),
        issue(4, { labels, state: "closed", closed_at: earlier }),
      ],
    });
    const byKey = new Map(
      Object.values(result.columns)
        .flat()
        .map((card) => [card.key, card.labels]),
    );
    expect(Object.fromEntries(byKey)).toEqual({
      "run:one": [],
      "spec:1": labels,
      "issue:2": labels,
      "issue:4": [],
    });
  });

  it("titles a run by its requirement until it has a title or an issue", () => {
    const title = (extra: Partial<RunSummary>) =>
      Object.values(
        board({
          runs: [run("one", { requirement_title: "Dig a pond", ...extra })],
          issues: [issue(3)],
        }).columns,
      )
        .flat()
        .find((card) => card.key === "run:one")?.title;
    expect(title({})).toBe("Dig a pond");
    expect(title({ requirement_title: null })).toBe("one");
    expect(title({ issues: [3] })).toBe(issue(3).title);
    expect(title({ title: "Pond", issues: [3] })).toBe("Pond");
  });

  it("prefers the run title over a linked issue title", () => {
    expect(
      cards(
        board({
          runs: [run("garden", { title: "Garden redesign", issues: [11] })],
          issues: [issue(11)],
        }),
      )[0]?.title,
    ).toBe("Garden redesign");
  });

  it.each([true, false])(
    "links a spec to a run using explicit issues (%s) or a PR branch",
    (explicit) => {
      const gardenSpec = spec(10, {
        prs: [{ number: 20, state: "merged", head_ref: "feat/garden" }],
      });
      const result = board({
        runs: [
          run("garden", {
            issues: explicit ? [10] : [],
            branches: ["feat/garden"],
          }),
        ],
        specs: [gardenSpec],
      });
      expect(cards(result)).toHaveLength(1);
      expect(cards(result)[0]).toMatchObject({
        key: "run:garden",
        title: gardenSpec.title,
        spec: gardenSpec,
        issues: [{ number: 10, state: "open" }],
      });
    },
  );

  it("sets the first linked spec in ascending issue order", () => {
    const first = spec(10);
    const result = board({
      runs: [run("garden", { issues: [20, 10] })],
      specs: [spec(20), first],
    });
    expect(cards(result)[0]?.spec).toEqual(first);
  });

  it.each([
    ["open", "idle", "todo"],
    // Only runs occupy plan to ship: an active spec without a run waits in todo.
    ["open", "active", "todo"],
    ["open", "failed", "todo"],
    ["closed", "done", "done"],
  ] as const)(
    "places an unlinked %s, %s spec in %s",
    (state, status, column) => {
      const gardenSpec = spec(10, {
        state,
        status,
        closed_at: state === "closed" ? later : null,
      });
      expect(cards(board({ specs: [gardenSpec] }))[0]).toEqual({
        key: "spec:10",
        column,
        title: gardenSpec.title,
        waiting: false,
        waiting_items: [],
        labels: [],
        issues: [
          { number: 10, title: gardenSpec.title, url: gardenSpec.url, state },
        ],
        spec: gardenSpec,
        run: null,
        sub_tickets: [],
        updated_at: state === "closed" ? later : earlier,
      });
    },
  );

  it.each([
    [null, "plan"],
    ["plan", "plan"],
    ["signoff", "plan"],
    ["build", "build"],
    ["review", "review"],
    ["ci", "ship"],
    ["merge", "ship"],
  ] as const)("maps phase %s to %s", (phase, column) => {
    expect(cards(board({ runs: [run("garden", { phase })] }))[0]?.column).toBe(
      column,
    );
  });

  it("finishes a done run even with open issues, and a run whose linked issues are all closed", () => {
    const result = board({
      runs: [
        run("finished", { status: "done", issues: [11] }),
        run("closed", { issues: [12, 13] }),
      ],
      issues: [
        issue(11),
        issue(12, { state: "closed", closed_at: later }),
        issue(13, { state: "closed", closed_at: later }),
      ],
    });
    expect(result.columns.done.map((card) => card.key)).toEqual([
      "run:closed",
      "run:finished",
    ]);
    expect(result.columns.done.map((card) => card.updated_at)).toEqual([
      earlier,
      earlier,
    ]);
  });

  it("does not finish a run with unknown or open linked issues", () => {
    const result = board({
      runs: [
        run("unknown", { issues: [11, 99] }),
        run("open", { issues: [12, 13] }),
      ],
      issues: [
        issue(11, { state: "closed" }),
        issue(12, { state: "closed" }),
        issue(13),
      ],
    });
    expect(result.columns.done).toEqual([]);
    expect(result.columns.build).toHaveLength(2);
  });

  it("keeps an unknown linked issue with null metadata and uses the next known title", () => {
    const result = board({
      runs: [
        run("garden", { issues: [1, 11] }),
        run("unknown", { issues: [99] }),
      ],
      issues: [issue(11)],
    });
    expect(
      result.columns.build.find((card) => card.key === "run:garden"),
    ).toMatchObject({
      title: "Garden issue 11",
      issues: [
        { number: 1, title: null, url: null, state: null },
        { number: 11 },
      ],
    });
    expect(
      result.columns.build.find((card) => card.key === "run:unknown"),
    ).toMatchObject({
      title: "unknown",
      issues: [{ number: 99, title: null }],
    });
  });

  it("pins a waiting run before a newer active run and counts it", () => {
    const result = board({
      runs: [
        run("newer", { updated_at: later }),
        run("waiting", { status: "waiting-user", waiting }),
      ],
    });
    expect(result.columns.build.map((card) => card.key)).toEqual([
      "run:waiting",
      "run:newer",
    ]);
    expect(result.columns.build[0]).toMatchObject({
      waiting: true,
      waiting_items: waiting,
      labels: [],
    });
    expect(result.counts).toEqual({
      todo: 0,
      in_progress: 2,
      waiting: 1,
      done: 0,
    });
  });

  it("derives spec waiting from its waiting items and never waits in done", () => {
    const result = board({
      runs: [run("closed", { status: "waiting-user", waiting, issues: [11] })],
      issues: [issue(11, { state: "closed" })],
      specs: [
        spec(10, { status: "active", waiting }),
        spec(20, { state: "closed", waiting, closed_at: later }),
      ],
    });
    // Without a run the spec waits in todo, still flagged as waiting.
    expect(result.columns.todo[0]).toMatchObject({
      key: "spec:10",
      waiting: true,
      waiting_items: waiting,
      labels: [],
    });
    expect(result.columns.done.every((card) => !card.waiting)).toBe(true);
    // Nothing to wait for is listed once a card is done.
    expect(
      result.columns.done.every((card) => card.waiting_items.length === 0),
    ).toBe(true);
    expect(result.counts).toEqual({
      todo: 1,
      in_progress: 0,
      waiting: 1,
      done: 2,
    });
  });

  it("gives a contested issue and spec to the latest run, including explicit versus fallback links", () => {
    const result = board({
      runs: [
        run("old", { issues: [10, 11] }),
        run("new", { updated_at: later, branches: ["feat/garden"] }),
      ],
      issues: [
        issue(11, {
          prs: [{ number: 21, state: "open", head_ref: "feat/garden" }],
        }),
      ],
      specs: [
        spec(10, {
          prs: [{ number: 20, state: "merged", head_ref: "feat/garden" }],
        }),
      ],
    });
    expect(cards(result)).toHaveLength(2);
    expect(
      result.columns.build.find((card) => card.key === "run:old"),
    ).toMatchObject({ issues: [], spec: null });
    expect(
      result.columns.build.find((card) => card.key === "run:new"),
    ).toMatchObject({
      issues: [{ number: 10 }, { number: 11 }],
      spec: { number: 10 },
    });
  });

  it("breaks ownership ties by input order and treats null updates as oldest", () => {
    const result = board({
      runs: [
        run("null", { issues: [11, 12], updated_at: null }),
        run("z-first", { issues: [11] }),
        run("a-second", { issues: [11] }),
        run("null-second", { issues: [12], updated_at: null }),
      ],
      issues: [issue(11), issue(12)],
    });
    expect(
      cards(result)
        .find((card) => card.key === "run:z-first")
        ?.issues.map((entry) => entry.number),
    ).toEqual([11]);
    expect(
      cards(result)
        .find((card) => card.key === "run:null")
        ?.issues.map((entry) => entry.number),
    ).toEqual([12]);
    expect(
      cards(result).find((card) => card.key === "run:a-second")?.issues,
    ).toEqual([]);
    expect(
      cards(result).find((card) => card.key === "run:null-second")?.issues,
    ).toEqual([]);
  });

  it("orders cards by newest update, null last, then key", () => {
    const result = board({
      runs: [
        run("z-null", { updated_at: null }),
        run("z-old"),
        run("new", { updated_at: later }),
        run("a-old"),
        run("a-null", { updated_at: null }),
      ],
    });
    expect(result.columns.build.map((card) => card.key)).toEqual([
      "run:new",
      "run:a-old",
      "run:z-old",
      "run:a-null",
      "run:z-null",
    ]);
  });

  it("uses closed_at for closed issue cards and updated_at for open ones", () => {
    const result = board({
      issues: [issue(11), issue(12, { state: "closed", closed_at: later })],
    });
    expect(result.columns.todo[0]).toMatchObject({
      key: "issue:11",
      updated_at: earlier,
      waiting: false,
      waiting_items: [],
      labels: [],
      run: null,
      spec: null,
    });
    expect(result.columns.done[0]).toMatchObject({
      key: "issue:12",
      updated_at: later,
      waiting: false,
    });
  });

  it("finishes a run on a closed sub-issue and attaches its parent spec", () => {
    const parent = spec(10);
    const subIssue = (state: "open" | "closed") => ({
      number: 12,
      title: "Garden sub-issue",
      url: "https://github.com/acme/garden/issues/12",
      state,
      spec: 10,
    });
    const open = board({
      runs: [run("garden", { phase: "review", issues: [12] })],
      specs: [parent],
      subIssues: [subIssue("open")],
    });
    expect(open.columns.review[0]).toMatchObject({
      key: "run:garden",
      spec: parent,
      issues: [{ number: 12, title: "Garden sub-issue", state: "open" }],
    });
    // The spec itself has no run of its own and stays in todo.
    expect(open.columns.todo.map((card) => card.key)).toEqual(["spec:10"]);
    const closed = board({
      runs: [run("garden", { phase: "merge", issues: [12] })],
      specs: [parent],
      subIssues: [subIssue("closed")],
    });
    expect(closed.columns.done.map((card) => card.key)).toEqual(["run:garden"]);
  });

  it("counts all six columns and is deterministic without mutating input", () => {
    const input: TrackingInput = freeze({
      runs: [
        run("plan", { phase: "plan" }),
        run("build", { issues: [12], status: "waiting-user", waiting }),
        run("review", { phase: "review" }),
        run("ship", { phase: "ci" }),
        run("done", { status: "done" }),
      ],
      specs: [spec(10), spec(20, { state: "closed", closed_at: later })],
      issues: [issue(11), issue(12)],
      subIssues: [],
    });
    const before = structuredClone(input);
    const result = buildTrackingBoard(input);
    expect(result.counts).toEqual({
      todo: 2,
      in_progress: 4,
      waiting: 1,
      done: 2,
    });
    expect(buildTrackingBoard(input)).toEqual(result);
    expect(input).toEqual(before);
  });

  it("returns six empty columns and zero counts without inputs", () => {
    expect(board()).toEqual({
      columns: {
        todo: [],
        plan: [],
        build: [],
        review: [],
        ship: [],
        done: [],
      },
      counts: { todo: 0, in_progress: 0, waiting: 0, done: 0 },
    });
  });
});
