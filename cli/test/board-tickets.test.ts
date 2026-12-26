import { describe, expect, it } from "vitest";
import {
  buildSpecDetail,
  parseMarker,
  type RawIssue,
  sortSpecs,
  ticketStatus,
  toLooseIssue,
} from "../src/board/tickets.js";
import type { SpecSummary, TicketMarker } from "../src/board/types.js";
import type { TaskStatus } from "../src/events/schema.js";

const early = "2026-06-01T00:00:00.000Z";
const later = "2026-06-02T00:00:00.000Z";
const latest = "2026-06-03T00:00:00.000Z";

function blocker(
  number: number,
  state: "OPEN" | "CLOSED",
): RawIssue["blockedBy"][number] {
  return {
    number,
    state,
    url: `https://github.com/acme/garden/issues/${number}`,
  };
}

function issue(number: number, overrides: Partial<RawIssue> = {}): RawIssue {
  return {
    number,
    title: `Garden task ${number}`,
    state: "OPEN",
    stateReason: null,
    url: `https://github.com/acme/garden/issues/${number}`,
    createdAt: early,
    updatedAt: early,
    closedAt: null,
    labels: [],
    assignees: [],
    blockedBy: [],
    prs: [],
    subIssuesSummary: { total: 0, completed: 0 },
    subIssues: [],
    ...overrides,
  };
}

function marker(body: string, at = early): TicketMarker {
  const parsed = parseMarker(body, at);
  if (!parsed) throw new Error("Expected a valid test marker.");
  return parsed;
}

function nested(): RawIssue {
  return issue(10, {
    title: "Garden planning",
    subIssuesSummary: { total: 2, completed: 0 },
    subIssues: [
      issue(30, { labels: ["needs-info"] }),
      issue(20, {
        title: "Irrigation",
        labels: ["sop:build"],
        subIssuesSummary: { total: 3, completed: 2 },
        subIssues: [
          issue(23, {
            updatedAt: latest,
            labels: ["ready-for-agent", "role:plumbing", "area:water"],
            blockedBy: [
              blocker(30, "OPEN"),
              blocker(21, "CLOSED"),
              blocker(99, "OPEN"),
            ],
            prs: [
              blocker(71, "OPEN"),
              { number: 72, state: "MERGED" },
              blocker(73, "CLOSED"),
            ],
          }),
          issue(22, {
            state: "CLOSED",
            stateReason: "NOT_PLANNED",
            labels: ["sop:build"],
          }),
          issue(21, { state: "CLOSED", stateReason: "COMPLETED" }),
        ],
      }),
    ],
  });
}

describe("ticketStatus", () => {
  const cases: [string, Partial<RawIssue>, TaskStatus][] = [
    [
      "closed wins over stale build and triage",
      {
        state: "CLOSED",
        labels: ["sop:build", "needs-info"],
      },
      "done",
    ],
    ["completed", { state: "CLOSED", stateReason: "COMPLETED" }, "done"],
    ["not planned", { state: "CLOSED", stateReason: "NOT_PLANNED" }, "dropped"],
    ["duplicate", { state: "CLOSED", stateReason: "DUPLICATE" }, "dropped"],
    [
      "human before build",
      {
        labels: ["ready-for-human", "sop:build"],
      },
      "waiting-user",
    ],
    [
      "needs info before blocker",
      {
        labels: ["needs-info"],
        blockedBy: [blocker(99, "OPEN")],
      },
      "waiting-user",
    ],
    ...(["design", "build", "review"] as const).map(
      (stage): [string, Partial<RawIssue>, TaskStatus] => [
        stage,
        {
          labels: [`sop:${stage}`],
          blockedBy: [blocker(99, "OPEN")],
        },
        "running",
      ],
    ),
    ["design gate", { labels: ["sop:design-gate"] }, "checking"],
    ["accept", { labels: ["sop:accept"] }, "waiting-user"],
    [
      "rework before blockers",
      {
        labels: ["sop:rework"],
        blockedBy: [blocker(99, "OPEN")],
      },
      "rework",
    ],
    [
      "open blocker before PR",
      {
        blockedBy: [blocker(99, "OPEN")],
        prs: [blocker(71, "OPEN")],
      },
      "planned",
    ],
    [
      "closed blockers",
      {
        blockedBy: [blocker(99, "CLOSED")],
      },
      "ready",
    ],
    ["open PR", { prs: [blocker(71, "OPEN")] }, "running"],
    ["merged PR", { prs: [{ number: 71, state: "MERGED" }] }, "ready"],
    ["closed PR", { prs: [blocker(71, "CLOSED")] }, "ready"],
    ["assignee alone", { assignees: ["garden-bot"] }, "ready"],
    ["triage alone", { labels: ["ready-for-agent"] }, "ready"],
    ["ordinary issue", {}, "ready"],
  ];
  it.each(cases)("%s", (_, overrides, expected) => {
    expect(ticketStatus(issue(11, overrides))).toBe(expected);
  });
});

describe("parseMarker", () => {
  it("reads every first-version kind and ignores the text after its first-line marker", () => {
    for (const kind of [
      "dispatch",
      "report",
      "review",
      "gate",
      "merge",
      "notify",
      "consolidated",
    ]) {
      expect(
        parseMarker(
          `<!-- sop:${kind} role=backend agent=garden-builder branch=feat/water commit=abcdef123456 cycle=2 verdict=passed stage=ci by=reviewer --> trailing text\nagent=unrelated cycle=99`,
          later,
        ),
      ).toEqual({
        kind,
        at: later,
        role: "backend",
        agent: "garden-builder",
        commit: "abcdef1",
        cycle: 2,
        verdict: "passed",
        stage: "ci",
      });
    }
  });

  it("accepts a review without an agent and validates optional values", () => {
    expect(
      parseMarker(
        "<!-- sop:review cycle=3 verdict=needs_changes -->\r\nReview notes.",
        latest,
      ),
    ).toEqual({
      kind: "review",
      at: latest,
      agent: null,
      role: null,
      commit: null,
      stage: null,
      cycle: 3,
      verdict: "needs_changes",
    });
    for (const cycle of ["-1", "1.5", "unknown", "9007199254740992"]) {
      expect(
        marker(`<!-- sop:gate cycle=${cycle} verdict=unknown -->`).cycle,
      ).toBeNull();
    }
    expect(marker("<!-- sop:gate -->").verdict).toBeNull();
  });

  it.each([
    "An ordinary discussion.",
    "Discussion\n<!-- sop:review verdict=passed -->",
    " <!-- sop:review verdict=passed -->",
    "<!-- sop:unknown cycle=1 -->",
    "<!-- sop:review verdict=passed",
    "<!-- sop:review\nverdict=passed -->",
  ])("ignores non-markers: %s", (body) => {
    expect(parseMarker(body, early)).toBeNull();
  });
});

describe("buildSpecDetail", () => {
  it("names issues from other repositories with their repository", () => {
    const foreign = (number: number, overrides: Partial<RawIssue> = {}) =>
      issue(number, {
        url: `https://github.com/acme/orchard/issues/${number}`,
        ...overrides,
      });
    const root = issue(10, {
      subIssuesSummary: { total: 3, completed: 0 },
      subIssues: [
        issue(11, {
          blockedBy: [
            {
              number: 11,
              state: "OPEN",
              url: "https://github.com/acme/orchard/issues/11",
            },
          ],
        }),
        foreign(11, {
          subIssuesSummary: { total: 1, completed: 0 },
          subIssues: [issue(12)],
        }),
      ],
    });
    const detail = buildSpecDetail(root, new Map());
    const byId = new Map(detail.tasks.map((task) => [task.id, task]));
    expect([...byId.keys()].sort()).toEqual(["#11", "#12", "acme/orchard#11"]);
    expect(byId.get("#11")?.after).toEqual(["acme/orchard#11"]);
    expect(byId.get("#11")?.ticket?.blocked_by).toEqual([
      { id: "acme/orchard#11", open: true, inside: true },
    ]);
    expect(byId.get("#12")?.ticket?.group).toBe("acme/orchard#11");
  });

  it("models nested groups, dependencies, markers, leaf progress and task ordering", () => {
    const root = nested();
    const before = structuredClone(root);
    const histories = new Map<string, readonly TicketMarker[]>([
      [
        issue(23).url,
        [
          marker(
            "<!-- sop:review agent=garden-reviewer cycle=2 verdict=passed -->",
            later,
          ),
          marker("<!-- sop:dispatch agent=garden-builder cycle=9 -->"),
          marker("<!-- sop:review cycle=3 verdict=needs_changes -->", latest),
        ],
      ],
    ]);
    const detail = buildSpecDetail(root, histories);
    expect(root).toEqual(before);
    expect(detail.tasks.map((task) => task.id)).toEqual([
      "#30",
      "#20",
      "#23",
      "#21",
      "#22",
    ]);
    const task = detail.tasks.find((entry) => entry.id === "#23");
    expect(task).toEqual({
      id: "#23",
      title: "Garden task 23",
      owner: "plumbing",
      after: ["#30", "#21"],
      status: "planned",
      note: null,
      refs: [],
      attempts: [],
      lanes: [],
      current_lane: null,
      created_at: early,
      updated_at: latest,
      last_activity_at: latest,
      order: 3,
      verdict: "needs_changes",
      verdict_at: latest,
      sent_back_by: null,
      ticket: {
        number: 23,
        url: "https://github.com/acme/garden/issues/23",
        labels: ["ready-for-agent", "role:plumbing", "area:water"],
        extra_labels: ["area:water"],
        assignees: [],
        group: "#20",
        children: null,
        blocked_by: [
          { id: "#30", open: true, inside: true },
          { id: "#21", open: false, inside: true },
          { id: "#99", open: true, inside: false },
        ],
        prs: [
          { number: 71, state: "open" },
          { number: 72, state: "merged" },
          { number: 73, state: "closed" },
        ],
        cycle: 9,
        markers: [
          histories.get(issue(23).url)?.[1],
          histories.get(issue(23).url)?.[0],
          histories.get(issue(23).url)?.[2],
        ],
      },
    });
    expect(detail.tasks.find((entry) => entry.id === "#20")).toMatchObject({
      order: 0,
      verdict: null,
      verdict_at: null,
      ticket: { group: null, children: { done: 2, total: 3 }, cycle: 0 },
    });
    expect(detail.tasks.find((entry) => entry.id === "#30")?.order).toBe(4);
    expect(detail.lanes_by).toBe("role");
    expect(detail.lane_labels).toEqual({ "": "", plumbing: "plumbing" });
    expect(detail.spec).toEqual({
      number: 10,
      title: "Garden planning",
      url: "https://github.com/acme/garden/issues/10",
      state: "open",
      status: "waiting-user",
      labels: [],
      // Progress counts the dropped leaf as finished; counts stay one per status,
      // so the status badges add up to the leaves.
      progress: { done: 2, total: 4 },
      counts: {
        total: 3,
        done: 1,
        open: 2,
        waiting_user: 1,
        running: 0,
        checking: 0,
        rework: 0,
        failed: 0,
        ready: 0,
        planned: 1,
        dropped: 1,
      },
      waiting: [{ id: "#30", title: "Garden task 30" }],
      updated_at: latest,
      closed_at: null,
      prs: [],
    });
    expect(detail.summary).toEqual({
      id: "spec:10",
      level: null,
      status: detail.spec.status,
      counts: detail.spec.counts,
      waiting: detail.spec.waiting,
      updated_at: latest,
      phase: null,
      active_agents: 0,
      lanes: 0,
      warnings: [],
      usage: null,
      title: null,
      requirement_title: null,
      issues: [],
      branches: [],
      started_at: null,
      latest_lane: null,
      sub_tickets: [],
      host: null,
    });
    expect(detail).toMatchObject({
      phases: [],
      lanes: [],
      files: [],
      decisions: [],
      reworks: [],
      flow_steps: [],
      talk: [],
      event_count: 0,
      as_of: null,
    });
  });

  it("prefers role lanes over multiple assignees, with an empty lane for unlabelled tasks", () => {
    const root = issue(10, {
      subIssues: [
        issue(12, { assignees: ["garden-two"] }),
        issue(11, { labels: ["role:water"], assignees: ["garden-one"] }),
      ],
    });
    const detail = buildSpecDetail(root, new Map());
    expect(detail.lanes_by).toBe("role");
    expect(detail.tasks.map((task) => task.owner)).toEqual(["water", ""]);
  });

  it("uses first assignees when there are two distinct logins", () => {
    const root = issue(10, {
      subIssues: [
        issue(11, { assignees: ["garden-one", "garden-two"] }),
        issue(12, { assignees: ["garden-two"] }),
        issue(13),
      ],
    });
    const detail = buildSpecDetail(root, new Map());
    expect(detail.lanes_by).toBe("assignee");
    expect(detail.tasks.map((task) => task.owner)).toEqual([
      "garden-one",
      "garden-two",
      "",
    ]);
    expect(detail.lane_labels).toEqual({
      "": "",
      "garden-one": "garden-one",
      "garden-two": "garden-two",
    });
  });

  it("falls back to parent groups with a single assignee", () => {
    const root = nested();
    for (const child of root.subIssues) {
      child.assignees = ["garden-one"];
      for (const leaf of child.subIssues) {
        leaf.labels = [];
        leaf.assignees = ["garden-one"];
      }
    }
    const detail = buildSpecDetail(root, new Map());
    expect(detail.lanes_by).toBe("group");
    expect(detail.lane_labels).toEqual({ "": "", "#20": "#20 Irrigation" });
    expect(detail.tasks.find((task) => task.id === "#20")?.owner).toBe("");
    expect(detail.tasks.find((task) => task.id === "#23")?.owner).toBe("#20");
  });

  it("ignores the spec's own assignee and second assignees when choosing lanes", () => {
    const root = nested();
    root.assignees = ["garden-lead"];
    for (const child of root.subIssues) {
      child.assignees = ["garden-one", "garden-two"];
      for (const leaf of child.subIssues) {
        leaf.labels = [];
        leaf.assignees = ["garden-one"];
      }
    }
    expect(buildSpecDetail(root, new Map()).lanes_by).toBe("group");
  });

  it("counts each leaf under one status, so the status counts add up to the leaves", () => {
    const detail = buildSpecDetail(nested(), new Map());
    const { counts, progress } = detail.spec;
    const perStatus =
      counts.done +
      counts.dropped +
      counts.waiting_user +
      counts.running +
      counts.checking +
      counts.rework +
      counts.failed +
      counts.ready +
      counts.planned;
    expect(
      perStatus,
      "A leaf must be counted under exactly one status; progress.done is where dropped leaves count as finished.",
    ).toBe(progress.total);
  });

  it("lists a waiting group issue, not only waiting leaves", () => {
    const root = nested();
    for (const child of root.subIssues) {
      child.labels = [];
      for (const leaf of child.subIssues) leaf.labels = [];
    }
    const group = root.subIssues.find((child) => child.subIssues.length > 0);
    if (!group) throw new Error("fixture has no group issue");
    group.labels = ["needs-info"];
    const detail = buildSpecDetail(root, new Map());
    expect(detail.spec.status).toBe("waiting-user");
    expect(detail.spec.waiting.map((w) => w.id)).toContain(`#${group.number}`);
  });

  it("orders all open statuses before completed tasks, with numeric ties", () => {
    const root = issue(10, {
      subIssues: [
        issue(112),
        issue(19),
        issue(11, { state: "CLOSED" }),
        issue(12, { state: "CLOSED", stateReason: "DUPLICATE" }),
        issue(13, { labels: ["sop:design-gate"] }),
        issue(14, { labels: ["sop:rework"] }),
        issue(15, { labels: ["sop:review"] }),
        issue(16, { labels: ["sop:accept"] }),
        issue(17, { blockedBy: [blocker(99, "OPEN")] }),
      ],
    });
    expect(
      buildSpecDetail(root, new Map()).tasks.map((task) => task.id),
    ).toEqual(["#16", "#15", "#14", "#13", "#19", "#112", "#17", "#11", "#12"]);
  });

  it("uses closed root state, otherwise active work, otherwise idle", () => {
    const root = nested();
    expect(
      buildSpecDetail({ ...root, state: "CLOSED", closedAt: latest }, new Map())
        .spec,
    ).toMatchObject({ status: "done", state: "closed", closed_at: latest });
    for (const label of ["sop:build", "sop:design-gate", "sop:rework"]) {
      expect(
        buildSpecDetail(
          issue(10, { subIssues: [issue(11, { labels: [label] })] }),
          new Map(),
        ).spec.status,
      ).toBe("active");
    }
    expect(
      buildSpecDetail(issue(10, { subIssues: [issue(11)] }), new Map()).spec
        .status,
    ).toBe("idle");
  });

  it("filters display labels and rejects non-GitHub URLs in every model", () => {
    const child = issue(11, {
      labels: [
        "ready-for-agent",
        "ready-for-human",
        "needs-info",
        "sop:build",
        "role:water",
        "bug",
      ],
      url: "https://github.com.example/issue/11",
    });
    const detail = buildSpecDetail(
      issue(10, {
        url: "javascript:alert(1)",
        subIssues: [child],
      }),
      new Map(),
    );
    expect(detail.spec.url).toBe("");
    expect(detail.tasks[0]?.ticket).toMatchObject({
      url: "",
      extra_labels: ["bug"],
    });
    expect(toLooseIssue(child)).toEqual({
      number: 11,
      title: child.title,
      url: "",
      labels: child.labels,
      updated_at: early,
    });
    expect(toLooseIssue(issue(12)).url).toBe(
      "https://github.com/acme/garden/issues/12",
    );
  });
});

describe("sortSpecs", () => {
  it("sorts open statuses, their update times, then closed dates without mutating input", () => {
    const base = buildSpecDetail(issue(10), new Map()).spec;
    const specs: SpecSummary[] = [
      { ...base, number: 1, state: "closed", status: "done", closed_at: later },
      { ...base, number: 2, status: "idle", updated_at: latest },
      { ...base, number: 3, status: "active", updated_at: early },
      { ...base, number: 4, status: "waiting-user", updated_at: early },
      { ...base, number: 5, status: "failed", updated_at: latest },
      { ...base, number: 6, status: "active", updated_at: latest },
      {
        ...base,
        number: 7,
        state: "closed",
        status: "done",
        closed_at: latest,
      },
    ];
    expect(sortSpecs(specs).map((spec) => spec.number)).toEqual([
      4, 6, 3, 5, 2, 7, 1,
    ]);
    expect(specs.map((spec) => spec.number)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });
});
