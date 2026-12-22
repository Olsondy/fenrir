import { describe, expect, it } from "vitest";
import type { RunEvent } from "../src/events/schema.js";
import type { Task } from "../src/events/tasks.js";
import type { MergeFacts, PullRequest } from "../src/host/merge.js";
import { commitsBehind, pullRequests } from "../src/host/merge.js";
import {
  closingGaps,
  missingSignoff,
  probeCommands,
  probeFailure,
  questionKey,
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
    probed: true,
    briefed: true,
    resumed: false,
    delivered: [],
    answers: [],
    answered: [],
    user_answers: [],
    checks_reported: null,
    reminders: 0,
    denied: [],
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

  it("needs an answer from the user after the plan was shown", () => {
    const answer = (at: string) =>
      host({ user_answers: [{ task: "signoff", at }] });
    expect(missingSignoff(host(), [asked])).toContain("not signed off");
    expect(missingSignoff(answer(early), [asked])).toBeDefined();
    expect(missingSignoff(answer(late), [phase("plan", early)])).toBeDefined();
    expect(missingSignoff(answer(late), [asked])).toBeUndefined();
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
