import { describe, expect, it } from "vitest";
import type { NewEvent, RunEvent } from "../src/events/schema.js";
import type { Task } from "../src/events/tasks.js";
import type { MergeFacts, PullRequest } from "../src/host/merge.js";
import { commitsBehind, pullRequests } from "../src/host/merge.js";
import {
  closingGaps,
  missingLevelAgreement,
  missingReworkAnswer,
  missingSignoff,
  needsFreshSession,
  probeCommands,
  probeFailure,
  questionKey,
  queueAfterReason,
  stepFromChain,
  stepFromMerge,
  stepFromRun,
  summaryLimit,
} from "../src/host/rules.js";
import type { HostRecord } from "../src/host/state.js";
import {
  hostEnvironment,
  readTurn,
  type TurnResult,
} from "../src/host/turn.js";
import { selectRun } from "../src/run/select.js";
import type { AgentRecord } from "../src/run/store.js";

const now = "2026-01-01T00:00:00.000Z";

function host(extra: Partial<HostRecord> = {}): HostRecord {
  return {
    run: "garden",
    branch: "feat/garden",
    base: "main",
    base_commit: "a".repeat(40),
    head: "b".repeat(40),
    after_run: null,
    session_id: "session",
    state: "running",
    supervisor: "one",
    turns: 2,
    turn_limit: 30,
    turn: null,
    turn_news: null,
    probed: true,
    briefed: true,
    resumed: false,
    queue: [],
    start_failures: [],
    chain_results: [],
    chain: null,
    queue_break: null,
    fresh: false,
    delivered: [],
    answers: [],
    answered: [],
    user_answers: [],
    checks_reported: null,
    reminders: 0,
    denied: [],
    board: null,
    message: "",
    reason: null,
    note: null,
    stop: null,
    started_at: now,
    updated_at: now,
    ...extra,
  };
}

function task(id: string, extra: Partial<Task> = {}): Task {
  return {
    branch: null,
    issue: null,
    id,
    title: id,
    owner: "host",
    after: [],
    status: "done",
    note: null,
    ref: null,
    attempts: [],
    verdict: null,
    created_at: now,
    updated_at: now,
    ...extra,
  };
}

function agent(extra: Partial<AgentRecord> = {}): AgentRecord {
  return {
    name: "agent-1",
    role: "worker",
    kind: "codex",
    session_id: null,
    pid: null,
    worktree: "",
    log: "",
    status: "running",
    exit_code: null,
    started_at: now,
    ended_at: null,
    final_message_file: "",
    reported_at: null,
    ...extra,
  };
}

const waiting = (note = "Merge?") =>
  task("merge", { status: "waiting-user", owner: "user", note });

const pr = (extra: Partial<PullRequest> = {}): PullRequest => ({
  number: 7,
  state: "OPEN",
  url: "https://github.com/acme/garden/pull/7",
  head: "b".repeat(40),
  base: "main",
  checks: [{ name: "test", result: "passed" }],
  ...extra,
});

const facts = (extra: Partial<MergeFacts> = {}): MergeFacts => ({
  head: "b".repeat(40),
  merged: false,
  dirty: false,
  pr: null,
  ...extra,
});

describe("next step of a managed run", () => {
  it("refuses a new session without an agent to continue", () => {
    expect(
      queueAfterReason(
        host(),
        [],
        { after: "one", task: "two", branch: "feat/task", newSession: true },
        "",
      ),
    ).toBe("--new-session requires --resume.");
  });
  it("checks the host before it gets the requirement", () => {
    expect(
      stepFromRun(host({ probed: false, briefed: false }), [], []),
    ).toMatchObject({ wake: { why: "probe" } });
    expect(stepFromRun(host({ briefed: false }), [], [])).toMatchObject({
      wake: { why: "brief" },
    });
  });

  it("delivers a finished agent once per attempt", () => {
    const done = agent({ status: "succeeded" });
    expect(stepFromRun(host(), [], [done])).toMatchObject({
      wake: { why: "news", agents: [done] },
    });
    const delivered = host({ delivered: ["agent-1#1"] });
    expect(stepFromRun(delivered, [], [done])).toBeNull();
    expect(stepFromRun(delivered, [], [{ ...done, attempt: 2 }])).toMatchObject(
      { do: "wake" },
    );
  });

  it("waits for agents, asks the user, and waits for both", () => {
    expect(stepFromRun(host(), [], [agent()])).toEqual({
      do: "wait",
      state: "waiting-agent",
    });
    expect(stepFromRun(host(), [waiting()], [])).toEqual({ do: "ask" });
    expect(stepFromRun(host(), [waiting()], [agent()])).toEqual({
      do: "wait",
      state: "waiting-user",
    });
  });

  it("holds an answer back until every open question has one", () => {
    const answers = [{ task: "plan", text: "yes" }];
    expect(stepFromRun(host({ answers }), [waiting()], [])).toEqual({
      do: "ask",
    });
    expect(stepFromRun(host({ answers }), [], [])).toMatchObject({
      wake: { why: "news" },
    });
  });

  it("blocks on the same question again, and allows a changed one", () => {
    const answered = [questionKey(waiting())];
    expect(stepFromRun(host({ answered }), [waiting()], [])).toMatchObject({
      do: "block",
      reason: "no-progress",
    });
    expect(
      stepFromRun(host({ answered, denied: ["Bash: x"] }), [waiting()], []),
    ).toMatchObject({ do: "block", reason: "permission" });
    expect(
      stepFromRun(host({ answered }), [waiting("Merge now?")], []),
    ).toEqual({ do: "ask" });
  });

  it("blocks at the turn limit instead of waking the host", () => {
    expect(
      stepFromRun(host({ turns: 30 }), [], [agent({ status: "failed" })]),
    ).toMatchObject({ do: "block", reason: "max-turns" });
  });

  it("waits for checks and reports them once per commit", () => {
    const pending = facts({
      pr: pr({ checks: [{ name: "test", result: "pending" }] }),
    });
    const gaps = ["not merged"];
    const wait = { do: "wait", state: "waiting-checks" };
    expect(stepFromMerge(host(), pending, gaps, true)).toEqual(wait);
    const none = facts({ pr: pr({ checks: [] }) });
    expect(stepFromMerge(host(), none, gaps, false)).toEqual(wait);
    expect(stepFromMerge(host(), none, gaps, true)).toMatchObject({
      wake: { why: "checks" },
    });
    const passed = facts({ pr: pr() });
    expect(stepFromMerge(host(), passed, gaps, true)).toMatchObject({
      wake: { why: "checks" },
    });
    expect(
      stepFromMerge(host({ checks_reported: pr().head }), passed, gaps, true),
    ).toMatchObject({ wake: { why: "reminder" } });
  });

  it("closes, blocks on a refused command, and gives up after two reminders", () => {
    const denied = ["Bash: pnpm test"];
    expect(stepFromMerge(host({ denied }), facts(), [], true)).toEqual({
      do: "close",
    });
    expect(stepFromMerge(host({ denied }), facts(), ["x"], true)).toMatchObject(
      {
        do: "block",
        reason: "permission",
        note: expect.stringContaining("pnpm test"),
      },
    );
    expect(
      stepFromMerge(host({ reminders: 2 }), facts(), ["x"], true),
    ).toMatchObject({ do: "block", reason: "no-progress" });
  });
});

describe("queued cards", () => {
  const card = {
    id: "q2",
    after: "one",
    task: "two",
    role: "worker",
    branch: "feat/work",
    promptFile: "/card.md",
  };
  const running = agent({ task: "one", worktree: "/work" });

  it("accepts a running or undelivered anchor, then only the queue's last task", () => {
    const options = { ...card, after: "one" };
    expect(
      queueAfterReason(host(), [running], options, "/work"),
    ).toBeUndefined();
    expect(
      queueAfterReason(
        host(),
        [{ ...running, status: "succeeded" }],
        options,
        "/work",
      ),
    ).toBeUndefined();
    expect(
      queueAfterReason(
        host({ delivered: ["agent-1#1"] }),
        [{ ...running, status: "succeeded" }],
        options,
        "/work",
      ),
    ).toContain("not this run's");
    const queued = host({ queue: [card], chain: "one" });
    expect(
      queueAfterReason(
        queued,
        [running],
        { ...card, task: "three", after: "two" },
        "/work",
      ),
    ).toBeUndefined();
    expect(
      queueAfterReason(queued, [running], { ...card, task: "three" }, "/work"),
    ).toContain("not the last queued");
    expect(queueAfterReason(queued, [running], card, "/work")).toContain(
      "already",
    );
    expect(
      queueAfterReason(
        host({ queue: [{ ...card, resume: "old" }] }),
        [running],
        { ...card, task: "three", resume: "old" },
        "/work",
      ),
    ).toContain("already queued earlier");
  });

  it("suppresses results and answers until the last link ends, including with an empty queue", () => {
    for (const queue of [[card], []]) {
      expect(
        stepFromRun(
          host({
            chain: "one",
            queue,
            answers: [{ task: "reply", text: "yes" }],
          }),
          [],
          [{ ...running, status: "succeeded" }],
        ),
      ).toEqual({ do: "wait", state: "waiting-agent" });
    }
    expect(
      stepFromRun(
        host({ queue_break: { reason: "missing file", tasks: ["two"] } }),
        [],
        [],
      ),
    ).toMatchObject({ wake: { why: "news" } });
  });

  it("shows open questions while a chain continues, then holds the answer until its end", () => {
    for (const queue of [[card], []]) {
      const current = host({ chain: "one", queue });
      expect(stepFromRun(current, [waiting()], [running])).toEqual({
        do: "wait",
        state: "waiting-user",
      });
      expect(
        stepFromRun(
          { ...current, answers: [{ task: "merge", text: "yes" }] },
          [],
          [running],
        ),
      ).toEqual({ do: "wait", state: "waiting-agent" });
    }
  });

  it("releases delivered tasks for corrections, but refuses active or undelivered attempts", () => {
    const done = agent({ name: "agent-2", task: "two", status: "succeeded" });
    const options = { ...card, resume: done.name };
    expect(
      queueAfterReason(
        host({ delivered: ["agent-2#1"] }),
        [running, done],
        options,
        "/work",
      ),
    ).toBeUndefined();
    expect(
      queueAfterReason(host(), [running, done], options, "/work"),
    ).toContain("already");
    expect(
      queueAfterReason(
        host({ delivered: ["agent-2#1"] }),
        [running, { ...done, status: "running" }],
        options,
        "/work",
      ),
    ).toContain("already");
    expect(
      queueAfterReason(
        host({ chain_results: [done] }),
        [running],
        options,
        "/work",
      ),
    ).toContain("already");
  });

  it("allows only results given to the active turn, while late results can anchor its queue", () => {
    const done = agent({
      name: "agent-2",
      task: "two",
      status: "succeeded",
      worktree: "/work",
    });
    const late = agent({
      name: "agent-late",
      task: "late",
      status: "succeeded",
      worktree: "/work",
    });
    const current = host({
      turn_news: { turn: 2, agents: ["agent-2#1"], queue_break: null },
      chain_results: [done],
    });
    const options = { ...card, resume: done.name };
    expect(
      queueAfterReason(current, [running, done, late], options, "/work"),
    ).toBeUndefined();
    expect(
      queueAfterReason(
        current,
        [running, done, late],
        { ...options, task: "late", resume: late.name },
        "/work",
      ),
    ).toContain("already");
    expect(
      queueAfterReason(
        current,
        [done, late],
        { ...options, after: "late" },
        "/work",
      ),
    ).toBeUndefined();
    expect(
      queueAfterReason(
        { ...current, state: "blocked" },
        [running, done],
        options,
        "/work",
      ),
    ).toContain("already");
    expect(
      queueAfterReason(
        { ...current, turns: 3 },
        [running, done],
        options,
        "/work",
      ),
    ).toContain("already");
    expect(
      queueAfterReason(
        { ...current, turn_news: null },
        [running, done],
        options,
        "/work",
      ),
    ).toContain("already");
    expect(
      queueAfterReason(
        current,
        [running, { ...done, status: "running" }],
        options,
        "/work",
      ),
    ).toContain("already");
  });

  it("allows the active turn's break notification without committing or forgetting it", () => {
    const stopped = { reason: "missing prompt", tasks: ["two"] };
    const current = host({
      queue_break: stopped,
      turn_news: { turn: 2, agents: [], queue_break: stopped },
    });
    expect(queueAfterReason(current, [running], card, "/work")).toBeUndefined();
    expect(current.queue_break).toEqual(stopped);
    expect(current.delivered).toEqual([]);
    expect(
      queueAfterReason(
        { ...current, turn_news: null },
        [running],
        card,
        "/work",
      ),
    ).toContain("previous chain broke");
    expect(
      queueAfterReason(
        { ...current, state: "blocked" },
        [running],
        card,
        "/work",
      ),
    ).toContain("previous chain broke");
    expect(
      queueAfterReason(
        { ...current, queue_break: { ...stopped, tasks: ["three"] } },
        [running],
        card,
        "/work",
      ),
    ).toContain("previous chain broke");
  });

  it("refuses an anchor received by this turn, but accepts its later running or finished resume", () => {
    const current = host({
      turn_news: { turn: 2, agents: ["agent-1#1"], queue_break: null },
    });
    for (const status of ["succeeded", "failed"] as const) {
      expect(
        queueAfterReason(current, [{ ...running, status }], card, "/work"),
      ).toContain("not this run's");
      expect(
        queueAfterReason(
          current,
          [{ ...running, status, attempt: 2 }],
          card,
          "/work",
        ),
      ).toBeUndefined();
    }
    expect(
      queueAfterReason(current, [{ ...running, attempt: 2 }], card, "/work"),
    ).toBeUndefined();
  });

  it("requires done only for a successor and fails closed on a missing or blocked first line", () => {
    const queued = host({ chain: "one", queue: [card] });
    const done = { ...running, status: "succeeded" as const };
    expect(stepFromChain(queued, running, "")).toEqual({ do: "wait" });
    expect(stepFromChain(queued, done, "\n\r\nSTATUS: done\nreceipt")).toEqual({
      do: "start",
    });
    for (const message of ["", "receipt\nSTATUS: done", "STATUS: blocked"])
      expect(stepFromChain(queued, done, message)).toMatchObject({
        do: "break",
      });
    expect(
      stepFromChain(queued, { ...done, status: "failed" }, "STATUS: done"),
    ).toMatchObject({ do: "break" });
    expect(
      stepFromChain(host({ chain: "one" }), done, "no status needed"),
    ).toEqual({ do: "end" });
  });

  it("includes an earlier attempt saved before a resume replaced its agent record", () => {
    const earlier = { ...running, status: "succeeded" as const };
    const next = { ...earlier, attempt: 2 };
    expect(
      stepFromRun(host({ chain_results: [earlier] }), [], [next]),
    ).toMatchObject({ wake: { agents: [earlier, next] } });
  });
});

describe("sign-off", () => {
  const phase = (name: "plan" | "signoff", at: string): RunEvent => ({
    at,
    run: "garden",
    source: "host",
    type: "phase.marked",
    phase: name,
  });
  const early = "2026-01-01T00:00:01.000Z";
  const late = "2026-01-01T00:00:03.000Z";
  const asked = phase("signoff", "2026-01-01T00:00:02.000Z");

  it("starts fresh only after all answers to the latest sign-off and with a level and plan", () => {
    const level: RunEvent = {
      type: "host.started",
      source: "cli",
      run: "garden",
      at: now,
      branch: "feat/garden",
      resumed: false,
      level: "lite",
    };
    const answered = host({
      answers: [{ task: "signoff", text: "change it" }],
      user_answers: [{ task: "signoff", at: late }],
    });
    expect(needsFreshSession(answered, [level, asked], 1)).toBe(true);
    expect(needsFreshSession(answered, [asked], 1)).toBe(false);
    expect(needsFreshSession(answered, [level, asked], 0)).toBe(false);
    expect(
      needsFreshSession(answered, [level, asked, phase("plan", late)], 1),
    ).toBe(false);
    expect(needsFreshSession(host(), [level, asked], 1)).toBe(false);
    const question: RunEvent = {
      type: "task.status",
      source: "host",
      run: "garden",
      at: late,
      task: "other",
      status: "waiting-user",
    };
    const added: RunEvent = {
      type: "task.added",
      source: "host",
      run: "garden",
      at: now,
      task: "other",
      owner: "user",
      title: "Question",
      after: [],
    };
    expect(
      needsFreshSession(answered, [level, asked, added, question], 1),
    ).toBe(false);
  });

  it("needs an answer from the user after the plan was shown", () => {
    const answer = (at: string) =>
      host({ user_answers: [{ task: "signoff", at }] });
    expect(missingSignoff(host(), [asked])).toContain("not signed off");
    expect(missingSignoff(answer(early), [asked])).toBeDefined();
    expect(missingSignoff(answer(late), [phase("plan", early)])).toBeDefined();
    expect(missingSignoff(answer(late), [asked])).toBeUndefined();
  });
});

describe("rework answers", () => {
  function log() {
    const events: RunEvent[] = [];
    const add = (event: NewEvent) => {
      events.push({
        ...event,
        run: "garden",
        at: new Date(Date.parse(now) + events.length).toISOString(),
      });
    };
    const question = (task = "question", owner = "user", after = ["card"]) =>
      add({
        source: "host",
        type: "task.added",
        task,
        title: task,
        owner,
        after,
      });
    const status = (task: string, status: "rework" | "done") =>
      add({ source: "host", type: "task.status", task, status });
    const attempt = (
      task = "card",
      status: "succeeded" | "failed" = "succeeded",
    ) => {
      const attempt = events.length + 1;
      add({
        source: "cli",
        type: "agent.dispatched",
        agent: "worker",
        attempt,
        role: "worker",
        kind: "codex",
        branch: "feat/garden",
        task,
        resumed: true,
      });
      add({
        source: "cli",
        type: "agent.exited",
        agent: "worker",
        attempt,
        status,
        exit_code: status === "succeeded" ? 0 : 1,
        recovered: false,
      });
    };
    const rounds = (count: number) => {
      for (let i = 0; i < count; i++) {
        attempt();
        status("card", "rework");
      }
    };
    const last = () => {
      const event = events.at(-1);
      if (!event) throw new Error("Missing event.");
      return event;
    };
    return { events, add, question, status, attempt, rounds, last };
  }

  it.each([
    ["lite", 1],
    ["full", 3],
  ] as const)("allows %s tasks %s automatic send-backs", (level, limit) => {
    const { events, add, rounds } = log();
    add({
      source: "cli",
      type: "host.started",
      branch: "feat/garden",
      resumed: false,
      level,
    });
    for (const current of [host(), null]) {
      expect(missingReworkAnswer(current, [], "card")).toBeUndefined();
      expect(missingReworkAnswer(current, events, "card")).toBeUndefined();
    }
    rounds(limit);
    for (const current of [host(), null])
      expect(missingReworkAnswer(current, events, "card")).toBeUndefined();
    rounds(1);
    for (const current of [host(), null]) {
      const reason = missingReworkAnswer(current, events, "card");
      expect(reason).toContain(
        level === "lite" ? "The lite run" : 'Task "card"',
      );
      expect(reason).toContain(`${limit + 1} times`);
      expect(reason).toContain("--owner user --after card");
      expect(reason).toContain("waiting-user");
      if (current) expect(reason).not.toContain("done");
      else
        expect(reason).toContain(
          "after the user's answer, set the question's task to done",
        );
    }
  });

  it("counts only successful exits attributed by agent and attempt, regardless of who sent work back", () => {
    const { events, add, rounds, attempt, status } = log();
    status("card", "rework");
    rounds(3);
    status("card", "rework");
    attempt("card", "failed");
    status("card", "rework");
    attempt("other");
    status("other", "rework");
    status("card", "rework");
    add({
      source: "cli",
      type: "agent.exited",
      agent: "unknown",
      attempt: 1,
      status: "succeeded",
      exit_code: 0,
      recovered: false,
    });
    status("card", "rework");
    for (const current of [host(), null])
      expect(missingReworkAnswer(current, events, "card")).toBeUndefined();
    for (const [attempt, task] of [
      [101, "card"],
      [102, "other"],
    ] as const)
      add({
        source: "cli",
        type: "agent.dispatched",
        agent: "worker",
        attempt,
        role: "worker",
        kind: "codex",
        branch: "feat/garden",
        task,
        resumed: true,
      });
    add({
      source: "cli",
      type: "agent.exited",
      agent: "worker",
      attempt: 101,
      status: "succeeded",
      exit_code: 0,
      recovered: false,
    });
    add({
      source: "host",
      type: "task.status",
      task: "card",
      status: "rework",
      by: "ci",
    });
    for (const current of [host(), null]) {
      expect(missingReworkAnswer(current, events, "card")).toContain("4 times");
      expect(missingReworkAnswer(current, events, "other")).toBeUndefined();
    }
  });

  it("counts lite send-backs across the run without blocking a new reviewer", () => {
    const { events, add, attempt, rounds, status } = log();
    add({
      source: "cli",
      type: "host.started",
      branch: "feat/garden",
      resumed: false,
      level: "lite",
    });
    rounds(1);
    expect(missingReworkAnswer(host(), events, "other")).toBeUndefined();
    attempt("other");
    status("other", "rework");
    expect(missingReworkAnswer(host(), events, "other")).toContain(
      "--after other",
    );
    expect(missingReworkAnswer(host(), events, "review")).toBeUndefined();
  });

  it("allows a user-approved second lite correction and asks again on the third", () => {
    const { events, add, rounds, question, status, last } = log();
    add({
      source: "cli",
      type: "host.started",
      branch: "feat/garden",
      resumed: false,
      level: "lite",
    });
    rounds(2);
    question();
    expect(missingReworkAnswer(host(), events, "card")).toContain("2 times");
    status("question", "done");
    const current = host({
      user_answers: [{ task: "question", at: last().at }],
    });
    expect(missingReworkAnswer(current, events, "card")).toBeUndefined();
    expect(missingReworkAnswer(null, events, "card")).toBeUndefined();
    rounds(1);
    expect(missingReworkAnswer(current, events, "card")).toContain("3 times");
    expect(missingReworkAnswer(null, events, "card")).toContain("3 times");
  });

  it("requires a managed answer to a related user task at or after the latest counted send-back", () => {
    const { events, rounds, question, status, last } = log();
    question();
    question("unrelated", "user", ["other"]);
    question("host-question", "host");
    const early = last().at;
    rounds(4);
    const latest = last().at;
    status("question", "done");
    for (const user_answers of [
      [],
      [{ task: "question", at: early }],
      [{ task: "unrelated", at: latest }],
      [{ task: "host-question", at: latest }],
      [{ task: "missing", at: latest }],
    ])
      expect(
        missingReworkAnswer(host({ user_answers }), events, "card"),
      ).toContain("4 times");
    expect(
      missingReworkAnswer(
        host({ user_answers: [{ task: "question", at: latest }] }),
        events,
        "card",
      ),
    ).toBeUndefined();
  });

  it("uses log position for unmanaged answers and ignores unrelated or earlier done records", () => {
    const { events, rounds, question, status, last } = log();
    question();
    question("unrelated", "user", ["other"]);
    question("host-question", "host");
    status("question", "done");
    rounds(4);
    status("unrelated", "done");
    status("host-question", "done");
    expect(missingReworkAnswer(null, events, "card")).toContain("4 times");
    status("question", "done");
    const done = last();
    done.at = now;
    expect(missingReworkAnswer(null, events, "card")).toBeUndefined();
  });

  it.each([false, true])(
    "allows retries after an answer but needs another answer on send-back five (managed: %s)",
    (managed) => {
      const { events, rounds, question, status, attempt, last } = log();
      question();
      rounds(4);
      status("question", "done");
      const current = managed
        ? host({ user_answers: [{ task: "question", at: last().at }] })
        : null;
      expect(missingReworkAnswer(current, events, "card")).toBeUndefined();
      attempt("card", "failed");
      status("card", "rework");
      expect(missingReworkAnswer(current, events, "card")).toBeUndefined();
      rounds(1);
      expect(missingReworkAnswer(current, events, "card")).toContain("5 times");
      status("question", "done");
      current?.user_answers.push({ task: "question", at: last().at });
      expect(missingReworkAnswer(current, events, "card")).toBeUndefined();
    },
  );
});

describe("level agreement", () => {
  const recorded: RunEvent = {
    source: "cli",
    type: "host.started",
    run: "garden",
    at: now,
    branch: "feat/garden",
    resumed: false,
    level: "lite",
  };

  it("allows repeating the level without an answer", () => {
    expect(missingLevelAgreement(host(), [recorded], "lite")).toBeUndefined();
  });

  it.each(["2025-12-31T23:59:59.000Z", now])(
    "refuses a change with an answer at %s, not later than the level",
    (at) => {
      const answered = host({ user_answers: [{ task: "approve", at }] });
      expect(missingLevelAgreement(answered, [recorded], "full")).toContain(
        "user's agreement",
      );
    },
  );

  it("requires any answer for the first level and a new answer after each recorded level", () => {
    const at = "2026-01-01T00:00:01.000Z";
    const answered = host({ user_answers: [{ task: "approve", at }] });
    expect(missingLevelAgreement(host(), [], "lite")).toContain("waiting-user");
    expect(missingLevelAgreement(answered, [], "lite")).toBeUndefined();
    expect(missingLevelAgreement(answered, [recorded], "full")).toBeUndefined();
    const changed: RunEvent = {
      source: "host",
      type: "phase.marked",
      run: "garden",
      at: "2026-01-01T00:00:02.000Z",
      phase: "plan",
      level: "full",
    };
    expect(
      missingLevelAgreement(answered, [recorded, changed], "lite"),
    ).toBeDefined();
  });
});

describe("closing conditions", () => {
  it.each(["no number", "", "-1", "1.5", "null", "9007199254740992"])(
    "rejects an invalid GitHub behind count %j",
    async (output) => {
      await expect(
        commitsBehind({
          root: "unused",
          branch: "feat/garden",
          base: "main",
          head: "abc",
          gh: async () => output,
        }),
      ).rejects.toThrow("invalid behind_by");
    },
  );

  it.each([0, 2])(
    "compares the encoded base and PR head through gh: %s",
    async (behind) => {
      expect(
        await commitsBehind({
          root: "unused",
          branch: "feat/garden",
          base: "release/next",
          head: "abc",
          gh: async (args) => {
            expect(args).toEqual([
              "api",
              "repos/{owner}/{repo}/compare/release%2Fnext...abc?per_page=1",
              "--jq",
              ".behind_by",
            ]);
            return `${behind}\n`;
          },
        }),
      ).toBe(behind);
    },
  );
  it("needs settled tasks, a merge, a clean worktree and a short summary", () => {
    const merged = facts({ merged: true });
    expect(closingGaps([task("a")], merged, 10)).toEqual([]);
    expect(
      closingGaps([task("a"), task("b", { status: "dropped" })], merged, 10),
    ).toEqual([]);
    expect(closingGaps([], merged, 10)).toEqual(["no task is done"]);
    const gaps = closingGaps(
      [task("a", { status: "checking" })],
      facts({ dirty: true, pr: pr() }),
      null,
    ).join("\n");
    for (const part of ["a (checking)", "#7 is open", "uncommitted", "missing"])
      expect(gaps).toContain(part);
    expect(closingGaps([task("a")], merged, summaryLimit + 1).join()).toContain(
      "limit",
    );
  });

  it("reads pull requests and their checks, the open one first, then the newest", async () => {
    const entry = {
      number: 1,
      state: "MERGED",
      url: "u",
      headRefOid: "c",
      baseRefName: "main",
      isCrossRepository: false,
      statusCheckRollup: null,
    };
    const result = await pullRequests(
      async () =>
        JSON.stringify([
          entry,
          { ...entry, number: 3, isCrossRepository: true },
          { ...entry, number: 4, state: "CLOSED" },
          {
            ...entry,
            number: 2,
            state: "OPEN",
            statusCheckRollup: [
              { name: "a", status: "IN_PROGRESS", conclusion: "" },
              { name: "b", status: "COMPLETED", conclusion: "SKIPPED" },
              { name: "c", status: "COMPLETED", conclusion: "TIMED_OUT" },
              { context: "d", state: "PENDING" },
              { context: "e", state: "SUCCESS" },
            ],
          },
        ]),
      "feat/garden",
    );
    expect(result.map((entry) => entry.number)).toEqual([2, 4, 1]);
    expect(result[0]?.base).toBe("main");
    expect(result[0]?.checks.map((check) => check.result)).toEqual([
      "pending",
      "passed",
      "failed",
      "pending",
      "passed",
    ]);
  });
});

describe("a host turn", () => {
  const commands = probeCommands("garden", "feat/garden");
  const turn = (extra: Partial<TurnResult> = {}): TurnResult => ({
    ok: true,
    session_id: "s",
    message: "checked",
    denied: [],
    calls: commands.map((command) => ({ command, failed: false })),
    tools: ["Bash"],
    permission_mode: "default",
    ...extra,
  });

  it("passes the preflight only on commands that ran", () => {
    expect(probeFailure(turn(), commands)).toBeNull();
    expect(probeFailure(turn({ calls: [] }), commands)).toContain(
      "git status --short",
    );
    expect(
      probeFailure(turn({ calls: [], tools: ["Read"] }), commands),
    ).toContain("no shell tool");
    expect(
      probeFailure(turn({ permission_mode: "bypassPermissions" }), commands),
    ).toContain("--permission-mode default");
  });

  it("reads calls, denials and the result from the stream", () => {
    const line = (value: unknown) => `${JSON.stringify(value)}\n`;
    const use = (id: string, command: string) => ({
      type: "tool_use",
      id,
      name: "Bash",
      input: { command },
    });
    const output =
      line({
        type: "system",
        subtype: "init",
        permissionMode: "default",
        tools: ["Bash"],
      }) +
      line({
        type: "assistant",
        message: { content: [use("1", "git status"), use("2", "ls")] },
      }) +
      line({
        type: "user",
        message: { content: [{ type: "tool_result", tool_use_id: "1" }] },
      }) +
      line({
        type: "result",
        subtype: "success",
        is_error: false,
        session_id: "s",
        result: "",
        permission_denials: [
          { tool_name: "Bash", tool_input: { command: "ls" } },
          { tool_name: "Write", tool_input: { file_path: "a.txt" } },
        ],
      });
    expect(readTurn(output, 0)).toMatchObject({
      ok: true,
      session_id: "s",
      calls: [
        { command: "git status", failed: false },
        { command: "ls", failed: true },
      ],
      denied: ["Bash: ls", "Write: a.txt"],
      permission_mode: "default",
    });
    expect(readTurn("", 1)).toMatchObject({ ok: false });
  });

  it("leaves the caller's session behind and names the run", () => {
    const env = hostEnvironment("/garden", "garden", {
      PATH: "p",
      CLAUDECODE: "1",
      CLAUDE_CODE_SESSION_ID: "outer",
      CLAUDE_CODE_GIT_BASH_PATH: "bash.exe",
      CLAUDE_CONFIG_DIR: "config",
    });
    expect(env).toEqual({
      PATH: "p",
      CLAUDE_CODE_GIT_BASH_PATH: "bash.exe",
      CLAUDE_CONFIG_DIR: "config",
      FENRIR_RUN: "garden",
      FENRIR_PROJECT: "/garden",
    });
    expect(() => selectRun("/garden", "other", env)).toThrow("garden");
    expect(selectRun("/garden", "garden", env)).toBe("garden");
    expect(selectRun("/elsewhere", "other", env)).toBe("other");
  });
});
