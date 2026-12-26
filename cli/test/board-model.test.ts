import { describe, expect, it } from "vitest";
import {
  buildRunDetail,
  replayLog,
  sortRunSummaries,
} from "../src/board/model.js";
import {
  laneActivityLimit,
  type RunSnapshot,
  type RunStatus,
} from "../src/board/types.js";
import {
  eventSchema,
  type NewEvent,
  type RunEvent,
  type TaskStatus,
  type TokenUsage,
} from "../src/events/schema.js";
import type { AgentRecord, RunRecord } from "../src/run/store.js";

function at(second: number): string {
  return new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString();
}

describe("board run level", () => {
  it.each(["provider", "home", "requested"] as const)(
    "reads attempt homes and new_session %s from dispatch events",
    (reason) => {
      const dispatch = event(1, {
        source: "cli",
        type: "agent.dispatched",
        agent: "builder",
        attempt: 1,
        role: "worker",
        kind: "codex",
        branch: "feat/example",
        task: null,
        resumed: false,
        home: "work",
        new_session: reason,
      });
      const source = snapshot([dispatch]);
      expect(buildRunDetail(source).lanes[0]).toMatchObject({
        home: "work",
        new_session: reason,
      });
      expect(buildRunDetail(replayLog(source)).lanes[0]).toMatchObject({
        home: "work",
        new_session: reason,
      });
      const fallback = buildRunDetail(
        snapshot([], {
          id: "example",
          agents: [agentRecord({ home: "other" })],
        }),
      );
      expect(fallback.lanes[0]).toMatchObject({
        home: "other",
        new_session: null,
      });
    },
  );
  it("uses only the events included in replay and preserves levels across omitted values", () => {
    const source = snapshot([
      event(0, {
        source: "cli",
        type: "host.started",
        branch: "feat/example",
        resumed: false,
      }),
      event(1, {
        source: "host",
        type: "phase.marked",
        phase: "plan",
        level: "lite",
      }),
      event(2, {
        source: "host",
        type: "phase.marked",
        phase: "review",
        level: "full",
      }),
      event(3, {
        source: "cli",
        type: "host.started",
        branch: "feat/example",
        resumed: true,
      }),
    ]);
    expect(buildRunDetail(snapshot()).summary.level).toBeNull();
    expect(buildRunDetail(source).summary.level).toBe("full");
    for (const [until, level] of [
      null,
      null,
      "lite",
      "full",
      "full",
    ].entries()) {
      expect(buildRunDetail(source, { until }).summary.level).toBe(level);
      expect(buildRunDetail(replayLog(source), { until }).summary.level).toBe(
        level,
      );
    }
  });
});

function event(second: number, value: NewEvent): RunEvent {
  return eventSchema.parse({ ...value, run: "example", at: at(second) });
}

function added(task: string, second: number, after: string[] = []): RunEvent {
  return event(second, {
    source: "host",
    type: "task.added",
    task,
    title: `Task ${task}`,
    owner: "host",
    after,
  });
}

function status(
  task: string,
  value: TaskStatus,
  second: number,
  note?: string,
  ref?: string,
): RunEvent {
  return event(second, {
    source: "host",
    type: "task.status",
    task,
    status: value,
    ...(note === undefined ? {} : { note }),
    ...(ref === undefined ? {} : { ref }),
  });
}

function dispatched(
  agent: string,
  attempt: number,
  second: number,
  task: string | null = "work",
): RunEvent {
  return event(second, {
    source: "cli",
    type: "agent.dispatched",
    agent,
    attempt,
    role: "worker",
    kind: "codex",
    branch: "feat/example",
    task,
    resumed: attempt > 1,
  });
}

function activity(
  agent: string,
  attempt: number,
  second: number,
  summary = "Read source",
  item?: string,
): RunEvent {
  return event(second, {
    source: "agent",
    type: "agent.activity",
    agent,
    attempt,
    kind: "command",
    summary,
    ...(item === undefined ? {} : { item }),
  });
}

function exited(agent: string, attempt: number, second: number): RunEvent {
  return event(second, {
    source: "cli",
    type: "agent.exited",
    agent,
    attempt,
    status: "succeeded",
    exit_code: 0,
    recovered: false,
  });
}

function agentRecord(overrides: Partial<AgentRecord> = {}): AgentRecord {
  return {
    name: "builder",
    role: "worker",
    kind: "codex",
    session_id: "session-1",
    pid: null,
    worktree: "/project/.worktree/feat/example",
    log: "logs/builder.jsonl",
    status: "succeeded",
    exit_code: 0,
    started_at: at(3),
    ended_at: at(9),
    final_message_file: "receipts/builder.md",
    reported_at: null,
    ...overrides,
  };
}

function snapshot(
  events: RunEvent[] = [],
  run: RunRecord | null = null,
): RunSnapshot {
  return {
    id: "example",
    project: "project",
    events,
    run,
    run_error: null,
    malformed_lines: 0,
    files: [".fenrir/runs/example/plan.md"],
    requirement_title: null,
    host_interrupted: false,
  };
}

function fixture(): RunEvent[] {
  return [
    event(0, {
      source: "host",
      type: "phase.marked",
      phase: "plan",
      note: "Agree on the interface",
    }),
    added("plan", 1),
    added("work", 2, ["plan"]),
    added("approval", 3, ["work"]),
    status("plan", "done", 4, "Plan accepted", "plan.md"),
    dispatched("builder", 1, 5),
    event(6, {
      source: "cli",
      type: "agent.started",
      agent: "builder",
      attempt: 1,
      pid: 42,
    }),
    event(7, {
      source: "cli",
      type: "agent.session",
      agent: "builder",
      attempt: 1,
      session_id: "session-1",
    }),
    event(8, {
      source: "agent",
      type: "agent.activity",
      agent: "builder",
      attempt: 1,
      kind: "command",
      summary: "Run checks",
      detail: "Checking types",
      item: "check",
      state: "started",
    }),
    event(9, {
      source: "agent",
      type: "agent.activity",
      agent: "builder",
      attempt: 1,
      kind: "command",
      summary: "Checks passed",
      item: "check",
      state: "completed",
    }),
    activity("builder", 1, 10, "Read source"),
    activity("builder", 1, 11, "Read source"),
    exited("builder", 1, 12),
    event(13, {
      source: "cli",
      type: "agent.reported",
      agent: "builder",
      attempt: 1,
    }),
    status("work", "rework", 14, "Handle partial lines", "reviews/first.md"),
    dispatched("builder", 2, 15),
    event(16, {
      source: "cli",
      type: "agent.started",
      agent: "builder",
      attempt: 2,
      pid: null,
    }),
    activity("builder", 2, 17, "Apply review"),
    dispatched("reviewer", 1, 18, "approval"),
    activity("reviewer", 1, 19, "Read receipt", "check"),
    status("work", "running", 20, undefined, "reviews/first.md"),
    status("work", "running", 21, undefined, "receipts/final.md"),
    status("approval", "waiting-user", 22, "Approve the result"),
    event(23, {
      source: "host",
      type: "phase.marked",
      phase: "review",
      note: "Review complete",
    }),
  ];
}

describe("run sub-ticket summaries", () => {
  const subTicket = (id: string, second: number, after: string[] = []) =>
    event(second, {
      source: "host",
      type: "task.added",
      task: id,
      title: `Task ${id}`,
      owner: "worker",
      branch: `feat/${id}`,
      after,
    });
  const linked = (
    task: string,
    second: number,
    issue: number,
    url = `https://github.com/acme/garden/issues/${issue}`,
  ) => event(second, { source: "cli", type: "task.issue", task, issue, url });
  const events = () => [
    added("plan", 0),
    status("plan", "done", 1),
    subTicket("soil", 2),
    subTicket("water", 3, ["soil", "plan"]),
    subTicket("flowers", 4, ["water", "plan"]),
    linked("soil", 5, 11),
    linked("water", 6, 12),
    status("soil", "done", 7),
    dispatched("builder", 1, 8, "water"),
    event(9, {
      source: "cli",
      type: "agent.started",
      agent: "builder",
      attempt: 1,
      pid: 42,
    }),
    event(10, {
      source: "agent",
      type: "agent.model",
      agent: "builder",
      attempt: 1,
      model: "garden-model",
    }),
  ];

  it("preserves registration order, dependencies and the running worker independently of task sorting", () => {
    const detail = buildRunDetail(snapshot(events()));
    expect(detail.tasks.map((task) => task.id)).toEqual([
      "water",
      "flowers",
      "plan",
      "soil",
    ]);
    expect(detail.summary.sub_tickets).toEqual([
      {
        id: "soil",
        number: 11,
        url: "https://github.com/acme/garden/issues/11",
        title: "Task soil",
        status: "done",
        after: [],
        lane: null,
      },
      {
        id: "water",
        number: 12,
        url: "https://github.com/acme/garden/issues/12",
        title: "Task water",
        status: "running",
        after: ["soil"],
        lane: {
          role: "worker",
          kind: "codex",
          model: "garden-model",
          effort: null,
          model_source: "agent",
          status: "running",
          started_at: at(9),
        },
      },
      {
        id: "flowers",
        number: null,
        url: null,
        title: "Task flowers",
        status: "planned",
        after: ["water"],
        lane: null,
      },
    ]);
  });

  it("replays task registration, issue links and worker state only as of until", () => {
    const source = snapshot(events());
    for (let until = 0; until <= source.events.length; until++) {
      expect(
        buildRunDetail(replayLog(source), { until }).summary.sub_tickets,
      ).toEqual(buildRunDetail(source, { until }).summary.sub_tickets);
    }
    expect(buildRunDetail(source, { until: 2 }).summary.sub_tickets).toEqual(
      [],
    );
    expect(
      buildRunDetail(source, { until: 3 }).summary.sub_tickets,
    ).toMatchObject([
      { id: "soil", number: null, url: null, status: "ready", lane: null },
    ]);
    expect(
      buildRunDetail(source, { until: 6 }).summary.sub_tickets,
    ).toMatchObject([{ number: 11 }, { number: null }, { number: null }]);
    expect(
      buildRunDetail(source, { until: 8 }).summary.sub_tickets[1],
    ).toMatchObject({ status: "ready", lane: null });
    expect(
      buildRunDetail(source).flow_steps.map((step) => step.index),
    ).not.toContain(6);
    expect(
      buildRunDetail(source).flow_steps.map((step) => step.index),
    ).not.toContain(7);
  });

  it("selects the newest live lane, then the newest completed lane for each sub-ticket", () => {
    const source = snapshot([
      subTicket("soil", 0),
      dispatched("first", 1, 1, "soil"),
      dispatched("second", 1, 2, "soil"),
      dispatched("third", 1, 3, "soil"),
      exited("third", 1, 4),
      exited("second", 1, 5),
      exited("first", 1, 6),
    ]);
    expect(
      buildRunDetail(source, { until: 4 }).summary.sub_tickets[0]?.lane,
    ).toEqual(
      buildRunDetail(snapshot([dispatched("third", 1, 3, "soil")])).summary
        .latest_lane,
    );
    expect(
      buildRunDetail(source, { until: 5 }).summary.sub_tickets[0]?.lane
        ?.started_at,
    ).toBeNull();
    // Model and effort identify which lane was selected, including live preference.
    source.events[1] = {
      ...source.events[1],
      model: "first-model",
    } as RunEvent;
    source.events[2] = {
      ...source.events[2],
      model: "second-model",
      effort: "high",
    } as RunEvent;
    source.events[3] = {
      ...source.events[3],
      model: "third-model",
    } as RunEvent;
    expect(
      buildRunDetail(source, { until: 5 }).summary.sub_tickets[0]?.lane,
    ).toMatchObject({
      model: "second-model",
      effort: "high",
      model_source: "config",
      status: "starting",
    });
    expect(
      buildRunDetail(source, { until: 6 }).summary.sub_tickets[0]?.lane?.model,
    ).toBe("first-model");
    expect(buildRunDetail(source).summary.sub_tickets[0]?.lane).toMatchObject({
      model: "third-model",
      status: "succeeded",
    });
  });

  it("uses events without run.json and keeps old logs empty and unsafe issue URLs null", () => {
    const source = snapshot([
      subTicket("soil", 0),
      linked("soil", 1, 11, "javascript:alert(1)"),
    ]);
    source.run_error = "Invalid run record";
    expect(buildRunDetail(source).summary.sub_tickets).toMatchObject([
      { number: 11, url: null, lane: null },
    ]);
    expect(
      buildRunDetail(snapshot([subTicket("soil", 0)])).summary.sub_tickets,
    ).toMatchObject([{ number: null, url: null }]);
    expect(buildRunDetail(snapshot(fixture())).summary.sub_tickets).toEqual([]);
  });
});

describe("board model", () => {
  it("keeps effort on its own attempt and replays model and effort together", () => {
    const events = [
      { ...dispatched("builder", 1, 0), model: "model-a", effort: "low" },
      exited("builder", 1, 1),
      { ...dispatched("builder", 2, 2), model: "model-b", effort: "high" },
      event(3, {
        source: "agent",
        type: "agent.model",
        agent: "builder",
        attempt: 2,
        model: "model-reported",
      }),
      exited("builder", 2, 4),
      dispatched("builder", 3, 5),
    ];
    const source = snapshot(events, {
      id: "example",
      agents: [agentRecord({ attempt: 3, effort: "max" })],
    });
    const detail = buildRunDetail(source);
    expect(detail.lanes.map((lane) => lane.effort)).toEqual([
      "low",
      "high",
      null,
    ]);
    expect(detail.summary.latest_lane?.effort).toBeNull();
    const expected = [
      null,
      { model: "model-a", effort: "low" },
      { model: "model-a", effort: "low" },
      { model: "model-b", effort: "high" },
      { model: "model-reported", effort: "high" },
      { model: "model-reported", effort: "high" },
      { model: null, effort: null },
    ];
    for (const [until, latest] of expected.entries()) {
      const replay = buildRunDetail(source, { until });
      if (latest === null) expect(replay.summary.latest_lane).toBeNull();
      else {
        expect(replay.lanes.at(-1)).toMatchObject(latest);
        expect(replay.summary.latest_lane).toMatchObject(latest);
      }
      expect(buildRunDetail(replayLog(source), { until })).toEqual(replay);
    }
  });

  it("reads recorded effort from run.json alone without inventing old values", () => {
    const detail = buildRunDetail(
      snapshot([], {
        id: "example",
        agents: [
          agentRecord(),
          agentRecord({ name: "reviewer", effort: "high" }),
        ],
      }),
    );
    expect(detail.lanes.map((lane) => lane.effort)).toEqual([null, "high"]);
    expect(detail.summary.latest_lane?.effort).toBe("high");
  });

  it("replays the managed host's model and effort at every turn boundary", () => {
    const cli = { source: "cli" } as const;
    const events = [
      event(0, {
        ...cli,
        type: "host.started",
        branch: "feat/example",
        resumed: false,
      }),
      event(1, {
        ...cli,
        type: "host.turn_started",
        turn: 1,
        model: "model-configured",
        effort: "high",
      }),
      event(2, {
        ...cli,
        type: "host.turn_ended",
        turn: 1,
        status: "succeeded",
        model: "model-reported",
      }),
      event(3, {
        ...cli,
        type: "host.turn_started",
        turn: 2,
        model: "model-next",
      }),
      event(4, {
        ...cli,
        type: "host.turn_ended",
        turn: 2,
        status: "succeeded",
      }),
      event(5, { ...cli, type: "host.turn_started", turn: 3 }),
      event(6, {
        ...cli,
        type: "host.turn_ended",
        turn: 3,
        status: "succeeded",
      }),
    ];
    const source = snapshot(events);
    const expected = [
      null,
      { state: "preparing", model: null, effort: null },
      { state: "preparing", model: "model-configured", effort: "high" },
      { state: "waiting", model: "model-reported", effort: "high" },
      { state: "preparing", model: "model-next", effort: null },
      { state: "waiting", model: "model-next", effort: null },
      { state: "preparing", model: "model-next", effort: null },
      { state: "waiting", model: "model-next", effort: null },
    ];
    for (const [until, host] of expected.entries()) {
      const replay = buildRunDetail(source, { until });
      if (host === null) expect(replay.summary.host).toBeNull();
      else expect(replay.summary.host).toMatchObject(host);
      expect(buildRunDetail(replayLog(source), { until })).toEqual(replay);
    }
  });

  it("preserves the reported host model across turns without a configured model in replay", () => {
    const cli = { source: "cli" } as const;
    const events = [
      event(0, {
        ...cli,
        type: "host.started",
        branch: "feat/example",
        resumed: false,
      }),
      event(1, { ...cli, type: "host.turn_started", turn: 1, effort: "high" }),
      event(2, {
        ...cli,
        type: "host.turn_ended",
        turn: 1,
        status: "succeeded",
        model: "model-reported",
      }),
      event(3, { ...cli, type: "host.turn_started", turn: 2 }),
      event(4, {
        ...cli,
        type: "host.turn_ended",
        turn: 2,
        status: "succeeded",
        model: "model-reported-next",
      }),
    ];
    const source = snapshot(events);
    const expected = [
      null,
      { state: "preparing", model: null, effort: null },
      { state: "preparing", model: null, effort: "high" },
      { state: "waiting", model: "model-reported", effort: "high" },
      { state: "preparing", model: "model-reported", effort: null },
      { state: "waiting", model: "model-reported-next", effort: null },
    ];
    for (const [until, host] of expected.entries()) {
      const replay = buildRunDetail(source, { until });
      if (host === null) expect(replay.summary.host).toBeNull();
      else expect(replay.summary.host).toMatchObject(host);
      expect(buildRunDetail(replayLog(source), { until })).toEqual(replay);
    }
  });

  it("shows a managed host, counts its usage, and asks for a blocked one", () => {
    const usage = (amount: number, context: number) => ({
      input_tokens: context,
      context_used: context,
      cost: { amount, currency: "USD" },
    });
    const cli = { source: "cli" } as const;
    const events = [
      event(1, {
        ...cli,
        type: "host.started",
        branch: "feat/garden",
        resumed: false,
      }),
      event(2, { ...cli, type: "host.turn_started", turn: 1 }),
      event(3, {
        ...cli,
        type: "host.turn_ended",
        turn: 1,
        status: "succeeded",
        usage: usage(0.1, 1000),
      }),
      event(4, { ...cli, type: "host.turn_started", turn: 2 }),
      event(5, {
        ...cli,
        type: "host.turn_ended",
        turn: 2,
        status: "succeeded",
        usage: usage(0.2, 1500),
      }),
      event(6, {
        ...cli,
        type: "host.blocked",
        reason: "permission",
        note: "Not permitted: pnpm test",
      }),
    ];
    const at4 = buildRunDetail(snapshot(events), { until: 4 }).summary;
    expect(at4).toMatchObject({
      status: "active",
      host: { state: "preparing" },
    });
    const {
      host,
      status,
      usage: total,
    } = buildRunDetail(snapshot(events)).summary;
    expect(status).toBe("waiting-user");
    expect(host).toMatchObject({
      state: "blocked",
      note: "Not permitted: pnpm test",
      turns: 2,
      model: null,
      effort: null,
      context_used: 1500,
    });
    expect(host?.usage?.cost?.amount).toBeCloseTo(0.3);
    expect(total?.input_tokens).toBe(2500);
    expect(buildRunDetail(snapshot([])).summary.host).toBeNull();
  });

  it("says what a host does before its first record, and its real state when it cannot go on", () => {
    const cli = { source: "cli" } as const;
    const started = event(1, {
      ...cli,
      type: "host.started",
      branch: "feat/garden",
      resumed: false,
    });
    const working = event(2, { ...cli, type: "host.turn_started", turn: 1 });
    const ended = event(3, {
      ...cli,
      type: "host.turn_ended",
      turn: 1,
      status: "succeeded",
    });
    const state = (
      events: RunEvent[],
      extra: Partial<ReturnType<typeof snapshot>> = {},
    ) => {
      const { status, host } = buildRunDetail({
        ...snapshot(events),
        ...extra,
      }).summary;
      return [status, host?.state];
    };
    const gone = { host_interrupted: true };
    expect(state([started])).toEqual(["active", "preparing"]);
    expect(state([started, working])).toEqual(["active", "preparing"]);
    expect(state([started, working, ended])).toEqual(["idle", "waiting"]);
    expect(state([started, working], gone)).toEqual([
      "waiting-user",
      "interrupted",
    ]);
    const blocked = event(3, {
      ...cli,
      type: "host.blocked",
      reason: "permission",
      note: "Not permitted: pnpm test",
    });
    expect(state([started, working, blocked])).toEqual([
      "waiting-user",
      "blocked",
    ]);
    const closed = event(3, { ...cli, type: "host.closed", status: "stopped" });
    expect(state([started, working, closed])).toEqual(["idle", "stopped"]);
    // From the first record on the page looks as it always did.
    const phase = event(3, {
      source: "host",
      type: "phase.marked",
      phase: "plan",
    });
    expect(state([started, working, phase], gone)).toEqual([
      "active",
      "working",
    ]);
  });

  it("limits verdicts and send-backs to replay state and retains registration order", () => {
    const rework = (second: number, task: string, by: string) =>
      event(second, {
        source: "host",
        type: "task.status",
        task,
        status: "rework",
        by,
      });
    const events = [
      rework(0, "work", "review"),
      added("work", 1),
      added("work", 2),
      rework(3, "work", "unregistered"),
      added("review", 4),
      event(5, {
        source: "host",
        type: "task.status",
        task: "review",
        status: "done",
        verdict: "needs_changes",
      }),
      status("review", "done", 6),
      event(7, {
        source: "host",
        type: "task.status",
        task: "work",
        status: "rework",
        by: "review",
        note: "Fix parsing",
      }),
      dispatched("reviewer", 1, 8, "review"),
      event(9, {
        source: "host",
        type: "task.status",
        task: "review",
        status: "done",
        verdict: "passed",
      }),
      status("work", "rework", 10),
      rework(11, "ghost", "review"),
      rework(12, "work", "review"),
    ];
    const source = snapshot(events);
    const before = buildRunDetail(source, { until: 3 });
    expect(before.tasks[0]).toMatchObject({
      created_at: at(1),
      order: 0,
      verdict: null,
      verdict_at: null,
      sent_back_by: null,
    });
    expect(before.reworks).toEqual([]);
    const checked = buildRunDetail(source, { until: 7 });
    expect(checked.tasks.find((task) => task.id === "review")).toMatchObject({
      created_at: at(4),
      order: 2,
      verdict: "needs_changes",
      verdict_at: at(5),
    });
    expect(checked.reworks).toEqual([]);
    expect(checked.tasks.find((task) => task.id === "work")?.sent_back_by).toBe(
      "unregistered",
    );
    const returned = buildRunDetail(source, { until: 8 });
    expect(returned.reworks).toEqual([
      { index: 8, at: at(7), from: "review", to: "work", note: "Fix parsing" },
    ]);
    expect(
      returned.tasks.find((task) => task.id === "work")?.sent_back_by,
    ).toBe("review");
    const reset = buildRunDetail(source, { until: 9 });
    expect(reset.tasks.find((task) => task.id === "review")).toMatchObject({
      verdict: null,
      verdict_at: null,
    });
    const full = buildRunDetail(source);
    expect(full.tasks.find((task) => task.id === "review")).toMatchObject({
      verdict: "passed",
      verdict_at: at(9),
    });
    expect(full.tasks.find((task) => task.id === "work")?.sent_back_by).toBe(
      "review",
    );
    expect(full.reworks).toEqual([
      ...returned.reworks,
      { index: 13, at: at(12), from: "review", to: "work", note: null },
    ]);
    for (const until of [0, 3, 7, 8, 9]) {
      expect(buildRunDetail(source, { until }).flow_steps).toEqual(
        full.flow_steps,
      );
    }
  });

  it("projects full workflow steps with parsed-event indexes and matching dispatch attempts", () => {
    const events = [
      added("work", 0),
      dispatched("builder", 1, 1),
      activity("builder", 1, 2),
      dispatched("builder", 2, 3, null),
      exited("builder", 1, 4),
      exited("builder", 2, 5),
      exited("unknown", 1, 6),
      event(7, {
        source: "host",
        type: "task.status",
        task: "work",
        status: "done",
        verdict: "passed",
        note: "Checked",
      }),
      event(8, {
        source: "host",
        type: "task.status",
        task: "work",
        status: "rework",
        by: "review",
      }),
      event(9, {
        source: "host",
        type: "phase.marked",
        phase: "review",
        note: "Review",
      }),
      event(10, { source: "host", type: "phase.marked", phase: "ci" }),
      event(11, {
        source: "cli",
        type: "agent.dispatched",
        agent: "reviewer",
        attempt: 1,
        role: "reviewer",
        kind: "claude",
        branch: "feat/example",
        task: "work",
        resumed: false,
      }),
      event(12, {
        source: "cli",
        type: "agent.exited",
        agent: "reviewer",
        attempt: 1,
        status: "failed",
        exit_code: 1,
        recovered: false,
      }),
      status("work", "checking", 13),
    ];
    const steps = buildRunDetail(snapshot(events), { until: 0 }).flow_steps;
    expect(steps).toEqual([
      {
        index: 1,
        at: at(0),
        type: "task.added",
        task: "work",
        title: "Task work",
        owner: "host",
      },
      {
        index: 2,
        at: at(1),
        type: "agent.dispatched",
        task: "work",
        kind: "codex",
        resumed: false,
      },
      {
        index: 4,
        at: at(3),
        type: "agent.dispatched",
        kind: "codex",
        resumed: true,
      },
      {
        index: 5,
        at: at(4),
        type: "agent.exited",
        task: "work",
        kind: "codex",
        status: "succeeded",
      },
      { index: 6, at: at(5), type: "agent.exited", status: "succeeded" },
      { index: 7, at: at(6), type: "agent.exited", status: "succeeded" },
      {
        index: 8,
        at: at(7),
        type: "task.status",
        task: "work",
        status: "done",
        verdict: "passed",
        note: "Checked",
      },
      {
        index: 9,
        at: at(8),
        type: "task.status",
        task: "work",
        status: "rework",
        by: "review",
      },
      {
        index: 10,
        at: at(9),
        type: "phase.marked",
        phase: "review",
        note: "Review",
      },
      { index: 11, at: at(10), type: "phase.marked", phase: "ci" },
      {
        index: 12,
        at: at(11),
        type: "agent.dispatched",
        task: "work",
        kind: "claude",
        resumed: false,
      },
      {
        index: 13,
        at: at(12),
        type: "agent.exited",
        task: "work",
        kind: "claude",
        status: "failed",
      },
      {
        index: 14,
        at: at(13),
        type: "task.status",
        task: "work",
        status: "checking",
      },
    ]);
    expect(JSON.parse(JSON.stringify(steps))).toStrictEqual(steps);
  });

  it("projects all nine event types, dependencies, task order and lane metadata", () => {
    const events = fixture();
    expect(new Set(events.map((entry) => entry.type)).size).toBe(9);
    const original = structuredClone(events);
    const detail = buildRunDetail(snapshot(events));
    expect(detail.tasks.map((task) => [task.id, task.status])).toEqual([
      ["approval", "waiting-user"],
      ["work", "running"],
      ["plan", "done"],
    ]);
    expect(detail.tasks[1]).toMatchObject({
      after: ["plan"],
      refs: ["reviews/first.md", "receipts/final.md"],
      lanes: ["builder#1", "builder#2"],
      current_lane: "builder#2",
      last_activity_at: at(17),
      attempts: [
        { agent: "builder", attempt: 1, status: "succeeded" },
        { agent: "builder", attempt: 2, status: "running" },
      ],
    });
    expect(detail.tasks[2]).toMatchObject({
      refs: ["plan.md"],
      lanes: [],
      current_lane: null,
      last_activity_at: at(4),
    });
    expect(detail.tasks[0]).toMatchObject({
      current_lane: "reviewer#1",
      last_activity_at: at(19),
    });
    expect(detail.lanes.map((lane) => lane.key)).toEqual([
      "builder#1",
      "builder#2",
      "reviewer#1",
    ]);
    expect(detail.lanes[0]).toMatchObject({
      status: "succeeded",
      role: "worker",
      kind: "codex",
      branch: "feat/example",
      task: "work",
      resumed: false,
      dispatched_at: at(5),
      started_at: at(6),
      session_id: "session-1",
      ended_at: at(12),
      exit_code: 0,
      recovered: false,
      activity_total: 3,
      from_run_json: false,
    });
    expect(detail.lanes[1]).toMatchObject({
      status: "running",
      attempt: 2,
      resumed: true,
      started_at: at(16),
    });
    expect(detail.lanes[2]).toMatchObject({
      status: "starting",
      started_at: null,
    });
    expect(detail.lanes[0]?.activities).toEqual([
      {
        at: at(8),
        updated_at: at(9),
        kind: "command",
        summary: "Checks passed",
        detail: "Checking types",
        item: "check",
        state: "completed",
      },
      {
        at: at(10),
        updated_at: at(10),
        kind: "command",
        summary: "Read source",
        detail: null,
        item: null,
        state: null,
      },
      {
        at: at(11),
        updated_at: at(11),
        kind: "command",
        summary: "Read source",
        detail: null,
        item: null,
        state: null,
      },
    ]);
    expect(detail.summary).toMatchObject({
      status: "waiting-user",
      phase: "review",
      active_agents: 2,
      lanes: 3,
      updated_at: at(23),
      warnings: [],
      waiting: [{ id: "approval", title: "Task approval" }],
      counts: {
        total: 3,
        open: 2,
        done: 1,
        waiting_user: 1,
        running: 1,
        checking: 0,
        rework: 0,
        failed: 0,
        ready: 0,
        planned: 0,
        dropped: 0,
      },
    });
    expect(detail.phases).toEqual([
      { phase: "plan", at: at(0), note: "Agree on the interface" },
      { phase: "review", at: at(23), note: "Review complete" },
    ]);
    expect(detail.decisions).toEqual([
      { ref: "review", at: at(23), note: "Review complete" },
      { ref: "approval", at: at(22), note: "Approve the result" },
      { ref: "work", at: at(14), note: "Handle partial lines" },
    ]);
    expect(detail.files).toEqual([".fenrir/runs/example/plan.md"]);
    expect(detail.as_of).toBeNull();
    expect(detail.reworks).toEqual([]);
    for (const task of detail.tasks) {
      expect(task.verdict).toBeNull();
      expect(task.verdict_at).toBeNull();
      expect(task.sent_back_by).toBeNull();
    }
    expect(events).toEqual(original);
  });

  it("sorts every task status stably and counts dropped work separately", () => {
    const statuses: TaskStatus[] = [
      "dropped",
      "done",
      "planned",
      "ready",
      "failed",
      "checking",
      "rework",
      "running",
      "waiting-user",
    ];
    const events = statuses.flatMap((value, index) => [
      added(value, index * 2, value === "planned" ? ["missing"] : []),
      status(value, value, index * 2 + 1),
    ]);
    events.push(added("ready-again", 20));
    const detail = buildRunDetail(snapshot(events));
    expect(detail.tasks.map((task) => task.id)).toEqual([
      "waiting-user",
      "running",
      "rework",
      "checking",
      "failed",
      "ready",
      "ready-again",
      "planned",
      "done",
      "dropped",
    ]);
    expect(detail.summary.counts).toEqual({
      total: 9,
      done: 1,
      open: 8,
      waiting_user: 1,
      running: 1,
      checking: 1,
      rework: 1,
      failed: 1,
      ready: 2,
      planned: 1,
      dropped: 1,
    });
    const dependency = buildRunDetail(
      snapshot([added("plan", 0), added("work", 1, ["plan"])]),
    );
    expect(dependency.tasks.map((task) => task.status)).toEqual([
      "ready",
      "planned",
    ]);
  });

  it.each<[string, RunEvent[], RunStatus]>([
    ["empty run", [], "idle"],
    ["ready task", [added("work", 0)], "idle"],
    [
      "dropped tasks only",
      [added("work", 0), status("work", "dropped", 1)],
      "idle",
    ],
    [
      "host running",
      [added("work", 0), status("work", "running", 1)],
      "active",
    ],
    ["starting lane", [dispatched("builder", 1, 0, null)], "active"],
    [
      "running lane",
      [
        dispatched("builder", 1, 0, null),
        event(1, {
          source: "cli",
          type: "agent.started",
          agent: "builder",
          attempt: 1,
          pid: null,
        }),
      ],
      "active",
    ],
    ["failed task", [added("work", 0), status("work", "failed", 1)], "failed"],
    [
      "merged run with a replaced failed task",
      [
        added("review-1", 0),
        status("review-1", "failed", 1),
        added("review-1b", 2),
        status("review-1b", "done", 3),
        added("merge", 4),
        status("merge", "done", 5),
      ],
      "done",
    ],
    [
      "accepted tasks",
      [
        added("work", 0),
        status("work", "done", 1),
        added("unused", 2),
        status("unused", "dropped", 3),
      ],
      "done",
    ],
    [
      "finished lanes without tasks",
      [dispatched("builder", 1, 0, null), exited("builder", 1, 1)],
      "done",
    ],
    [
      "failed lane without tasks",
      [
        dispatched("builder", 1, 0, null),
        event(1, {
          source: "cli",
          type: "agent.exited",
          agent: "builder",
          attempt: 1,
          status: "failed",
          exit_code: 1,
          recovered: true,
        }),
      ],
      "done",
    ],
    [
      "active before failed",
      [
        added("work", 0),
        status("work", "failed", 1),
        dispatched("builder", 1, 2, null),
      ],
      "active",
    ],
    [
      "waiting before active",
      [
        added("work", 0),
        status("work", "waiting-user", 1),
        dispatched("builder", 1, 2, null),
      ],
      "waiting-user",
    ],
  ])("derives run status for %s", (_name, events, expected) => {
    expect(buildRunDetail(snapshot(events)).summary.status).toBe(expected);
  });

  it("summarizes the run's requirement, branches, start and latest lane", () => {
    const marked = (second: number, extra: Record<string, unknown>) =>
      event(second, {
        source: "host",
        type: "phase.marked",
        phase: "plan",
        ...extra,
      } as NewEvent);
    const events = [
      marked(0, { title: "First title", issues: [37, 33] }),
      dispatched("builder", 1, 1),
      event(2, {
        source: "cli",
        type: "agent.dispatched",
        agent: "checker",
        attempt: 1,
        role: "reviewer",
        kind: "agy",
        branch: "feat/other",
        task: null,
        resumed: false,
        model: "model-x",
      }),
      dispatched("builder", 2, 3),
      marked(4, { title: "Better title" }),
    ];
    const summary = buildRunDetail(snapshot(events)).summary;
    expect(summary).toMatchObject({
      title: "Better title",
      issues: [33, 37],
      branches: ["feat/example", "feat/other"],
      started_at: at(0),
    });
    // builder attempt 2 is still starting, so it is the newest live lane.
    expect(summary.latest_lane).toMatchObject({
      role: "worker",
      kind: "codex",
    });
    const none = buildRunDetail(snapshot([])).summary;
    expect(none).toMatchObject({
      title: null,
      issues: [],
      branches: [],
      started_at: null,
      latest_lane: null,
      sub_tickets: [],
    });
  });

  it("shows each lane's model and latest usage and adds usage up for the run", () => {
    const usage = (
      second: number,
      agent: string,
      attempt: number,
      value: TokenUsage,
    ) =>
      event(second, {
        source: "agent",
        type: "agent.usage",
        agent,
        attempt,
        usage: value,
      });
    const configured = event(1, {
      source: "cli",
      type: "agent.dispatched",
      agent: "builder",
      attempt: 1,
      role: "worker",
      kind: "codex",
      branch: "feat/example",
      task: "work",
      resumed: false,
      model: "model-config",
    });
    const events = [
      added("work", 0),
      configured,
      usage(2, "builder", 1, { input_tokens: 10, output_tokens: 1 }),
      usage(3, "builder", 1, {
        input_tokens: 30,
        output_tokens: 3,
        cost: { amount: 0.5, currency: "USD" },
      }),
      dispatched("checker", 1, 4),
      event(5, {
        source: "agent",
        type: "agent.model",
        agent: "checker",
        attempt: 1,
        model: "model-stream",
      }),
      usage(6, "checker", 1, {
        input_tokens: 5,
        context_used: 5,
        cost: { amount: 0.25, currency: "USD" },
      }),
      dispatched("plain", 1, 7),
    ];
    const detail = buildRunDetail(snapshot(events));
    expect(
      detail.lanes.map(({ model, model_source, usage: value }) => ({
        model,
        model_source,
        usage: value,
      })),
    ).toEqual([
      {
        model: "model-config",
        model_source: "config",
        usage: {
          input_tokens: 30,
          output_tokens: 3,
          cost: { amount: 0.5, currency: "USD" },
        },
      },
      {
        model: "model-stream",
        model_source: "agent",
        usage: {
          input_tokens: 5,
          context_used: 5,
          cost: { amount: 0.25, currency: "USD" },
        },
      },
      { model: null, model_source: null, usage: null },
    ]);
    expect(detail.summary.usage).toEqual({
      input_tokens: 35,
      output_tokens: 3,
      cost: { amount: 0.75, currency: "USD" },
    });
    // A replay shows usage as of its last event.
    expect(
      buildRunDetail(snapshot(events), { until: 3 }).summary.usage,
    ).toEqual({ input_tokens: 10, output_tokens: 1 });
  });

  it("ignores lifecycle and activity for unknown attempts", () => {
    const detail = buildRunDetail(
      snapshot([
        activity("unknown", 1, 0),
        exited("unknown", 1, 1),
        event(2, {
          source: "cli",
          type: "agent.started",
          agent: "unknown",
          attempt: 1,
          pid: null,
        }),
        event(3, {
          source: "cli",
          type: "agent.session",
          agent: "unknown",
          attempt: 1,
          session_id: "unknown",
        }),
        event(4, {
          source: "cli",
          type: "agent.reported",
          agent: "unknown",
          attempt: 1,
        }),
      ]),
    );
    expect(detail.lanes).toEqual([]);
    expect(detail.tasks).toEqual([]);
  });

  it("keeps folded activity totals and last activity even outside the visible limit", () => {
    const events = [
      added("work", 0),
      dispatched("builder", 1, 1),
      activity("builder", 1, 2, "Old", "old"),
    ];
    for (let index = 0; index < laneActivityLimit + 1; index++) {
      events.push(activity("builder", 1, index + 3, `Read ${index}`));
    }
    events.push(activity("builder", 1, 1000, "Old completed", "old"));
    const detail = buildRunDetail(snapshot(events));
    expect(detail.lanes[0]?.activity_total).toBe(laneActivityLimit + 2);
    expect(detail.lanes[0]?.activities).toHaveLength(laneActivityLimit);
    expect(detail.lanes[0]?.activities[0]?.summary).toBe("Read 1");
    expect(detail.lanes[0]?.activities.at(-1)?.summary).toBe(
      `Read ${laneActivityLimit}`,
    );
    expect(detail.tasks[0]?.last_activity_at).toBe(at(1000));
  });

  it("folds optional fields without clearing them and scopes items to a lane", () => {
    const detail = buildRunDetail(
      snapshot([
        dispatched("builder", 1, 0),
        dispatched("reviewer", 1, 1),
        event(2, {
          source: "agent",
          type: "agent.activity",
          agent: "builder",
          attempt: 1,
          kind: "tool",
          item: "same",
          summary: "Start",
          detail: "Details",
          state: "started",
        }),
        activity("reviewer", 1, 3, "Separate", "same"),
        activity("builder", 1, 4, "Progress", "same"),
        event(5, {
          source: "agent",
          type: "agent.activity",
          agent: "builder",
          attempt: 1,
          kind: "tool",
          item: "same",
          summary: "Failed",
          detail: "",
          state: "failed",
        }),
      ]),
    );
    expect(detail.lanes[0]?.activities).toEqual([
      {
        at: at(2),
        updated_at: at(5),
        kind: "tool",
        item: "same",
        summary: "Failed",
        detail: "",
        state: "failed",
      },
    ]);
    expect(detail.lanes[1]?.activities[0]?.summary).toBe("Separate");
  });

  it.each([
    [
      "C:\\Project\\.worktree\\feat\\example",
      "Read c:/PROJECT/.worktree/feat/example/src/model.ts",
      "C:\\PROJECT\\docs\\guide.md",
      "Read src/model.ts",
      "docs\\guide.md",
    ],
    [
      "/project/.worktree/feat/example",
      "Read /project/.worktree/feat/example/src/model.ts",
      "/project/docs/guide.md",
      "Read src/model.ts",
      "docs/guide.md",
    ],
    [
      "/project/.worktree/feat/example",
      "Read /PROJECT/src/model.ts",
      "/project-other/source.ts",
      "Read /PROJECT/src/model.ts",
      "/project-other/source.ts",
    ],
    [
      "/project[one]/.worktree/feat/example",
      "Read /project[one]/.worktree/feat/example/src/model.ts",
      "/project[one]/docs/guide.md",
      "Read src/model.ts",
      "docs/guide.md",
    ],
  ])(
    "relativizes paths from %s",
    (worktree, summary, detail, expectedSummary, expectedDetail) => {
      const events = [
        dispatched("builder", 1, 0),
        event(1, {
          source: "agent",
          type: "agent.activity",
          agent: "builder",
          attempt: 1,
          kind: "file_change",
          summary,
          detail,
        }),
      ];
      const result = buildRunDetail(
        snapshot(events, {
          id: "example",
          agents: [agentRecord({ worktree })],
        }),
      );
      expect(result.lanes[0]?.activities[0]).toMatchObject({
        summary: expectedSummary,
        detail: expectedDetail,
      });
      expect(
        buildRunDetail(snapshot(events)).lanes[0]?.activities[0],
      ).toMatchObject({
        summary,
        detail,
      });
    },
  );

  it.each([
    "/project/.worktree/feat/example",
    "C:\\Project\\.worktree\\feat\\example",
  ])(
    "replays from a log without run.json exactly as from the full snapshot (%s)",
    (worktree) => {
      const separator = worktree.includes("\\") ? "\\" : "/";
      const inside = (path: string) => `${worktree}${separator}${path}`;
      const root = worktree.slice(0, worktree.indexOf(`${separator}.worktree`));
      const events = [
        ...fixture(),
        dispatched("builder", 3, 24),
        event(25, {
          source: "agent",
          type: "agent.activity",
          agent: "builder",
          attempt: 3,
          kind: "file_change",
          summary: `Edit ${inside("src/model.ts")}`,
          detail: `Also ${root}${separator}docs${separator}guide.md`,
          item: "edit",
          state: "started",
        }),
        event(26, {
          source: "agent",
          type: "agent.activity",
          agent: "builder",
          attempt: 3,
          kind: "file_change",
          summary: `Edited ${inside("src/page.ts")}`,
          item: "edit",
          state: "completed",
        }),
        activity("reviewer", 1, 27, `Read ${inside("receipt.md")}`),
      ];
      const full = snapshot(events, {
        id: "example",
        agents: [
          agentRecord({ worktree }),
          agentRecord({ name: "reviewer", worktree, session_id: null }),
        ],
      });
      const log = replayLog(full);
      expect(log.run).toBeNull();
      const json = JSON.stringify(log);
      expect(json).not.toContain(JSON.stringify(worktree).slice(1, -1));
      expect(json).not.toContain(JSON.stringify(root).slice(1, -1));
      expect(json).toContain("Edit src/model.ts");
      for (let until = 0; until <= events.length; until++) {
        expect(buildRunDetail(log, { until })).toEqual(
          buildRunDetail(full, { until }),
        );
      }
      // The full snapshot itself is left as it was.
      expect(
        full.events.some(
          (entry) =>
            entry.type === "agent.activity" && entry.summary.includes(worktree),
        ),
      ).toBe(true);
    },
  );

  it("uses the newest lane when no lane is active", () => {
    const detail = buildRunDetail(
      snapshot([
        added("work", 0),
        dispatched("builder", 1, 1),
        exited("builder", 1, 2),
        dispatched("builder", 2, 3),
        exited("builder", 2, 4),
      ]),
    );
    expect(detail.tasks[0]).toMatchObject({
      current_lane: "builder#2",
      last_activity_at: at(4),
    });
  });

  it("recovers a missing exit from the matching run.json attempt and warns", () => {
    const source = snapshot([dispatched("builder", 1, 0)], {
      id: "example",
      agents: [agentRecord()],
    });
    const detail = buildRunDetail({
      ...source,
      malformed_lines: 2,
      run_error: "Invalid record",
    });
    expect(detail.lanes[0]).toMatchObject({
      status: "succeeded",
      exit_code: 0,
      ended_at: at(9),
      from_run_json: false,
    });
    expect(detail.summary.warnings).toEqual([
      { code: "malformedLines", vars: { n: 2 } },
      { code: "runJsonError", vars: { error: "Invalid record" } },
      { code: "noExitEvent", vars: { agent: "builder" } },
    ]);
    expect(buildRunDetail(source, { until: 1 }).lanes[0]?.status).toBe(
      "starting",
    );
    expect(buildRunDetail(source, { until: 1 }).summary.warnings).toEqual([]);
    const differentAttempt = snapshot(source.events, {
      id: "example",
      agents: [agentRecord({ attempt: 2 })],
    });
    expect(buildRunDetail(differentAttempt).lanes[0]?.status).toBe("starting");
    const complete = snapshot(
      [...source.events, exited("builder", 1, 2)],
      source.run,
    );
    expect(buildRunDetail(complete).lanes[0]?.ended_at).toBe(at(2));
    for (const overrides of [
      { status: "running", ended_at: null } as const,
      { ended_at: null },
    ]) {
      const incomplete = snapshot(source.events, {
        id: "example",
        agents: [agentRecord(overrides)],
      });
      expect(buildRunDetail(incomplete).summary.warnings).toEqual([]);
    }
  });

  it("builds old runs from run.json alone, including default and resumed attempts", () => {
    const source = snapshot([], {
      id: "example",
      agents: [
        agentRecord(),
        agentRecord({
          name: "reviewer",
          kind: "claude",
          attempt: 3,
          task: "review",
          status: "failed",
          exit_code: 1,
          ended_at: at(12),
        }),
      ],
    });
    const detail = buildRunDetail(source);
    expect(detail.summary).toMatchObject({
      status: "done",
      updated_at: at(12),
      lanes: 2,
      warnings: [],
    });
    expect(detail.lanes[0]).toEqual({
      key: "builder#1",
      agent: "builder",
      attempt: 1,
      role: "worker",
      kind: "codex",
      branch: null,
      task: null,
      resumed: false,
      status: "succeeded",
      session_id: "session-1",
      exit_code: 0,
      recovered: false,
      dispatched_at: at(3),
      started_at: at(3),
      ended_at: at(9),
      activities: [],
      activity_total: 0,
      from_run_json: true,
      home: null,
      new_session: null,
      model: null,
      effort: null,
      model_source: null,
      usage: null,
    });
    expect(detail.lanes[1]).toMatchObject({
      key: "reviewer#3",
      resumed: true,
      task: "review",
      status: "failed",
      from_run_json: true,
    });
    const empty = buildRunDetail(source, { until: 0 });
    expect(empty.lanes).toEqual([]);
    // A replay before the first event knows no time; run.json is later state.
    expect(empty.summary.updated_at).toBeNull();
    const running = snapshot([], {
      id: "example",
      agents: [agentRecord({ status: "running", ended_at: null })],
    });
    expect(buildRunDetail(running).summary).toMatchObject({
      status: "active",
      updated_at: at(3),
    });
  });

  it.each([0, 10, 1000, -1])(
    "limits replay to %s events while retaining total event count",
    (until) => {
      const events = fixture();
      const detail = buildRunDetail(snapshot(events), { until });
      const included = Math.max(0, Math.min(until, events.length));
      expect(detail.event_count).toBe(events.length);
      expect(detail.as_of).toBe(included ? events[included - 1]?.at : null);
      expect(detail.tasks).toHaveLength(included ? 3 : 0);
      if (until === 10) {
        expect(detail.summary.phase).toBe("plan");
        expect(detail.lanes).toHaveLength(1);
        expect(detail.lanes[0]?.activities).toHaveLength(1);
        expect(detail.tasks.find((task) => task.id === "work")?.refs).toEqual(
          [],
        );
      }
    },
  );

  it("uses newest timestamps, empty defaults and unannotated phase entries", () => {
    const empty = buildRunDetail(snapshot());
    expect(empty.summary).toMatchObject({
      phase: null,
      updated_at: null,
      status: "idle",
    });
    expect(empty.decisions).toEqual([]);
    const detail = buildRunDetail(
      snapshot([
        event(9, { source: "host", type: "phase.marked", phase: "build" }),
        event(2, { source: "host", type: "phase.marked", phase: "review" }),
      ]),
    );
    expect(detail.summary.updated_at).toBe(at(9));
    expect(detail.summary.phase).toBe("review");
    expect(detail.phases[0]?.note).toBeNull();
    expect(detail.decisions).toEqual([]);
  });

  it("sorts run summaries by status, newest time, null last, then id without mutation", () => {
    const base = buildRunDetail(snapshot()).summary;
    const runs = [
      { ...base, id: "done", status: "done" as const, updated_at: at(99) },
      { ...base, id: "idle", status: "idle" as const },
      { ...base, id: "failed", status: "failed" as const },
      { ...base, id: "z", status: "active" as const, updated_at: at(1) },
      { ...base, id: "a", status: "active" as const, updated_at: at(1) },
      { ...base, id: "new", status: "active" as const, updated_at: at(2) },
      { ...base, id: "no-time", status: "active" as const },
      { ...base, id: "wait", status: "waiting-user" as const },
    ];
    const before = structuredClone(runs);
    expect(sortRunSummaries(runs).map((run) => run.id)).toEqual([
      "wait",
      "new",
      "a",
      "z",
      "no-time",
      "failed",
      "idle",
      "done",
    ]);
    expect(runs).toEqual(before);
  });
});
