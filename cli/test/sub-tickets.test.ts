import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parse, stringify } from "yaml";
import { ensureWorktree } from "../src/commands/dispatch.js";
import { hostCheck, hostResume, hostStop } from "../src/commands/host.js";
import { status } from "../src/commands/status.js";
import { mark, taskAdd, taskBatch, taskSet } from "../src/commands/task.js";
import { loadConfig } from "../src/config/index.js";
import { appendEvent, readEvents } from "../src/events/log.js";
import { reduceTasks } from "../src/events/tasks.js";
import { subTicketReasons } from "../src/host/merge.js";
import { wakePrompt } from "../src/host/prompts.js";
import {
  attemptKeyOf,
  freshReason,
  needsFreshSession,
  stepFromRun,
  type Wake,
} from "../src/host/rules.js";
import {
  type HostRecord,
  readHost,
  updateHost,
  writeHost,
} from "../src/host/state.js";
import { Supervisor } from "../src/host/supervisor.js";
import * as turns from "../src/host/turn.js";
import * as detached from "../src/run/detached.js";
import {
  type AgentRecord,
  readRunOrEmpty,
  writeRun,
} from "../src/run/store.js";
import { setupDispatchProject } from "./helpers/dispatch-project.js";

describe("sub-ticket tasks and slots", () => {
  const project = setupDispatchProject();
  afterEach(() => vi.restoreAllMocks());
  const events = () => readEvents(project.root, "test");
  const run = () => readRunOrEmpty(project.root, "test");
  const host = async () => {
    const record = await readHost(project.root, "test");
    if (!record) throw new Error("Missing test host.");
    return record;
  };
  const tasks = async () => reduceTasks(await events());
  const add = (id: string, branch = `feat/${id}`) =>
    taskAdd(
      id,
      { run: "test", title: id, owner: "worker", branch },
      project.root,
    );
  const batch = (text: string) =>
    taskBatch({ run: "test" }, project.root, Readable.from([text]));
  const configure = async (
    sub_tickets: { max_parallel?: number; max_count?: number } = {},
  ) => {
    const file = join(project.root, ".fenrir/config.yaml");
    const config = parse(await readFile(file, "utf8"));
    config.host = { kind: "claude", launch_args: [] };
    config.sub_tickets = sub_tickets;
    await writeFile(file, stringify(config));
  };
  const managed = async () => {
    await ensureWorktree(project.root, "feat/parent");
    const head = (await project.git("rev-parse", "HEAD")).stdout.trim();
    const at = new Date().toISOString();
    const record: HostRecord = {
      run: "test",
      branch: "feat/parent",
      base: "main",
      base_commit: head,
      head,
      after_run: null,
      session_id: "session",
      state: "waiting-agent",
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
      started_at: at,
      updated_at: at,
    };
    await mkdir(join(project.root, ".fenrir/runs/test"), { recursive: true });
    await writeHost(project.root, record);
    await appendEvent(project.root, "test", {
      source: "cli",
      type: "host.started",
      branch: record.branch,
      resumed: false,
      level: "full",
    });
    await appendEvent(project.root, "test", {
      source: "host",
      type: "phase.marked",
      phase: "build",
    });
    await configure();
    await writeFile(
      join(project.root, ".fenrir/runs/test/requirement.md"),
      "Implement the change.",
    );
    return record;
  };
  const runner = (id = "one") =>
    new Supervisor({
      root: project.root,
      run: "test",
      id,
    }) as unknown as {
      advance(): Promise<boolean>;
      turn(record: HostRecord, wake: Wake): Promise<boolean>;
    };
  const gated = async () => {
    project.launchArgs = [`--fake-card-gates=${join(project.root, "gate")}`];
    await project.configure();
    await managed();
  };
  const send = async (id: string, card: number, suffix = "") => {
    const file = join(project.root, `${id}.txt`);
    await writeFile(file, `[chain-card:${card}${suffix}]`);
    return project.dispatch({
      task: id,
      branch: `feat/${id}`,
      promptFile: file,
    });
  };
  const release = async (card: number) =>
    writeFile(join(project.root, `gate-${card}`), "");

  it("uses strict bounded configuration with backward compatible defaults", async () => {
    expect((await loadConfig(project.root)).sub_tickets).toEqual({
      max_parallel: 2,
      max_count: 4,
    });
    for (const settings of [
      { max_parallel: 0 },
      { max_parallel: 11 },
      { max_count: 21 },
      { max_count: 1.5 },
      { unknown: 1 },
    ]) {
      await configure(settings);
      await expect(loadConfig(project.root)).rejects.toThrow("sub_tickets");
    }
  });

  it("projects branch and the latest issue into JSON and conditional text columns", async () => {
    await appendEvent(project.root, "test", {
      source: "cli",
      type: "task.issue",
      task: "missing",
      issue: 1,
      url: "ignored",
    });
    await add("one");
    await taskAdd(
      "plain",
      { run: "test", title: "plain", owner: "worker" },
      project.root,
    );
    for (const issue of [2, 3])
      await appendEvent(project.root, "test", {
        source: "cli",
        type: "task.issue",
        task: "one",
        issue,
        url: `https://example.com/${issue}`,
      });
    const result = JSON.parse(
      await status({ run: "test", json: true }, project.root),
    );
    expect(result.tasks).toMatchObject([
      { branch: "feat/one", issue: { number: 3 } },
      { branch: null, issue: null },
    ]);
    const text = await status({ run: "test" }, project.root);
    expect(text).toContain("BRANCH\tISSUE");
    expect(text).toContain("feat/one\t#3");
    expect(text).toContain("\t-\t-\tplain");
  });

  it.each([false, true])(
    "validates branch adds in both forms (batch=%s)",
    async (inBatch) => {
      const attempt = (id: string, branch: string) =>
        inBatch
          ? batch(`add ${id} --title task --owner worker --branch ${branch}`)
          : add(id, branch);
      await managed();
      await expect(attempt("parent", "FEAT/parent")).rejects.toThrow(
        "conflicts",
      );
      await add("one", "feat/x");
      for (const branch of [
        "feat/x",
        "FEAT/X/1",
        "FEAT",
        "../escape",
        "bad..branch",
      ])
        await expect(attempt("bad", branch)).rejects.toThrow();
      await configure({ max_count: 1 });
      await expect(attempt("two", "feat/two")).rejects.toThrow("max_count");
      await taskSet(
        "one",
        "dropped",
        { run: "test", note: "Superseded." },
        project.root,
      );
      await attempt("two", "feat/two");
      await appendEvent(project.root, "test", {
        source: "host",
        type: "phase.marked",
        phase: "build",
        level: "lite",
      });
      await expect(attempt("three", "feat/three")).rejects.toThrow(
        "lite run is not split",
      );
    },
  );

  it("counts earlier adds in a batch and refuses another run's reserved branch", async () => {
    await managed();
    await configure({ max_count: 1 });
    await expect(
      batch(
        "add one --title one --owner worker --branch feat/one\nadd two --title two --owner worker --branch feat/two",
      ),
    ).rejects.toThrow("max_count");
    expect(await tasks()).toEqual([]);
    await add("one");
    await expect(
      taskAdd(
        "other",
        { run: "other", title: "other", owner: "worker", branch: "FEAT/ONE" },
        project.root,
      ),
    ).rejects.toThrow("owns sub-ticket");
    await expect(
      project.dispatch({ run: "other", branch: "feat/one" }),
    ).rejects.toThrow("owns sub-ticket");
  });

  it("requires an explicit commit without a parent and validates --from before writes", async () => {
    await add("one");
    await expect(
      project.dispatch({ task: "one", branch: "feat/other" }),
    ).rejects.toThrow("--branch feat/one");
    await expect(
      project.dispatch({ task: "one", branch: "feat/one" }),
    ).rejects.toThrow("needs --from");
    for (const from of ["-bad", "missing-ref"])
      await expect(
        project.dispatch({ task: "one", branch: "feat/one", from }),
      ).rejects.toThrow("--from");
    expect((await run()).agents).toEqual([]);
    const name = await project.dispatch({
      task: "one",
      branch: "feat/one",
      from: "main",
    });
    await project.completed("test", name);
    await expect(
      project.dispatch({
        task: "one",
        branch: "feat/one",
        resume: name,
        from: "main",
      }),
    ).rejects.toThrow("--from cannot");
    await project.dispatch({ task: "one", branch: "feat/one", resume: name });
  });

  it("names the workers that fill an unmanaged run's slots", async () => {
    project.launchArgs = [`--fake-card-gates=${join(project.root, "gate")}`];
    await project.configure();
    await writeFile(join(project.root, "task.txt"), "[chain-card:1]");
    for (const id of ["one", "two", "three"]) await add(id);
    const one = await project.dispatch({
      task: "one",
      branch: "feat/one",
      from: "main",
    });
    const two = await project.dispatch({
      task: "two",
      branch: "feat/two",
      from: "main",
    });
    await expect(
      project.dispatch({ task: "three", branch: "feat/three", from: "main" }),
    ).rejects.toThrow(`${one} (one), ${two} (two)`);
    expect((await run()).agents).toHaveLength(2);
  });

  it("starts the third ticket in a free slot from the parent's latest commit and wakes once", async () => {
    await gated();
    for (const id of ["one", "two", "three"]) await add(id);
    const one = await send("one", 1);
    const two = await send("two", 2);
    expect(await send("three", 3)).toBe("Queued three: 2 workers are running.");
    await expect(send("three", 3)).rejects.toThrow("already queued");
    const supervisor = runner();
    const turn = vi.spyOn(supervisor, "turn").mockResolvedValue(false);
    await project.git(
      "-C",
      join(project.root, ".worktree/feat/parent"),
      "commit",
      "--allow-empty",
      "-m",
      "test: advance parent",
    );
    const head = (await project.git("rev-parse", "feat/parent")).stdout.trim();
    await release(1);
    await project.completed("test", one);
    await supervisor.advance();
    const three = (await run()).agents.find((agent) => agent.task === "three");
    expect(three).toBeDefined();
    expect((await project.git("rev-parse", "feat/three")).stdout.trim()).toBe(
      head,
    );
    await supervisor.advance();
    expect(turn).not.toHaveBeenCalled();
    await release(2);
    await release(3);
    await project.completed("test", two);
    await project.completed("test", three?.name ?? "missing");
    await supervisor.advance();
    expect(turn).toHaveBeenCalledOnce();
    expect(turn.mock.calls[0]?.[1]).toMatchObject({
      why: "news",
      agents: expect.arrayContaining([
        expect.objectContaining({ task: "one" }),
        expect.objectContaining({ task: "two" }),
        expect.objectContaining({ task: "three" }),
      ]),
    });
  });

  it("reports two failed queued starts, starts the fourth, and includes running work", async () => {
    await gated();
    await configure({ max_parallel: 1, max_count: 4 });
    for (const id of ["one", "two", "three", "four"]) await add(id);
    const one = await send("one", 1);
    for (const [id, card] of [
      ["two", 2],
      ["three", 3],
      ["four", 4],
    ] as const)
      await send(id, card);
    for (const task of ["two", "three"])
      await writeFile(join(project.root, `${task}.txt`), "");
    await release(1);
    await project.completed("test", one);
    const supervisor = runner();
    const turn = vi.spyOn(supervisor, "turn").mockResolvedValue(false);
    for (const _ of [1, 2, 3]) await supervisor.advance();
    expect((await host()).start_failures.map((entry) => entry.task)).toEqual([
      "two",
      "three",
    ]);
    expect((await run()).agents.some((agent) => agent.task === "four")).toBe(
      true,
    );
    await supervisor.advance();
    const wake = turn.mock.calls[0]?.[1];
    if (!wake) throw new Error("The failures did not wake the host.");
    const prompt = await wakePrompt(await host(), wake, "");
    expect(prompt).toContain("Could not start task two: Prompt file is empty");
    expect(prompt).toContain(
      "Could not start task three: Prompt file is empty",
    );
    expect(prompt).toContain("Still running: four (");
    await release(4);
  });

  it.each(["blocked", "failed"])(
    "wakes for a %s worker while another runs",
    async (mode) => {
      await gated();
      for (const id of ["one", "two"]) await add(id);
      const one = await send("one", 1, ":blocked");
      await send("two", 2);
      await release(1);
      await project.completed("test", one);
      if (mode === "failed") {
        const record = await run();
        const first = record.agents[0];
        if (first) first.status = "failed";
        await writeRun(project.root, record);
      }
      const supervisor = runner();
      const turn = vi.spyOn(supervisor, "turn").mockResolvedValue(false);
      await supervisor.advance();
      const wake = turn.mock.calls[0]?.[1];
      if (!wake) throw new Error("Worker failure did not wake the host.");
      expect(await wakePrompt(await host(), wake, "")).toContain(
        "Still running: two (",
      );
      await release(2);
    },
  );

  it("starts slots with an open question, preserves ordering when the limit drops, and excludes ordinary tasks", async () => {
    await gated();
    for (const id of ["one", "two", "three"]) await add(id);
    const one = await send("one", 1);
    const two = await send("two", 2);
    await send("three", 3);
    await taskAdd(
      "question",
      { run: "test", title: "Question", owner: "user" },
      project.root,
    );
    await taskSet(
      "question",
      "waiting-user",
      { run: "test", note: "Continue?" },
      project.root,
    );
    await configure({ max_parallel: 1 });
    const supervisor = runner();
    vi.spyOn(supervisor, "turn").mockResolvedValue(false);
    await release(1);
    await project.completed("test", one);
    await supervisor.advance();
    expect((await host()).queue).toHaveLength(1);
    await taskAdd(
      "plain",
      { run: "test", title: "plain", owner: "worker" },
      project.root,
    );
    const plain = await project.dispatch({
      task: "plain",
      branch: "feat/plain",
    });
    expect(plain).toMatch(/^agent-/);
    await release(2);
    await project.completed("test", two);
    await supervisor.advance();
    expect((await host()).queue).toEqual([]);
    expect((await run()).agents.some((agent) => agent.task === "three")).toBe(
      true,
    );
    await release(3);
  });

  it("repairs a recorded slot at any queue position without making it a chain", async () => {
    await gated();
    await add("one");
    const one = await send("one", 1);
    const record = await run();
    const first = record.agents.find((agent) => agent.name === one);
    if (!first) throw new Error("Missing worker.");
    first.queue_id = "committed";
    await writeRun(project.root, record);
    await updateHost(project.root, "test", (record) => {
      record.queue = ["waiting", "committed"].map((id) => ({
        id,
        after: null,
        task: id,
        role: "worker",
        branch: `feat/${id}`,
        promptFile: "missing",
      }));
    });
    await runner().advance();
    expect((await host()).queue.map((entry) => entry.id)).toEqual(["waiting"]);
    expect((await host()).chain).toBeNull();
    expect((await run()).agents).toHaveLength(1);
    await release(1);
  });

  it("queues a resume and stops only waiting work", async () => {
    await gated();
    for (const id of ["one", "two", "three"]) await add(id);
    const one = await send("one", 1);
    await release(1);
    await project.completed("test", one);
    const two = await send("two", 2);
    const three = await send("three", 3);
    expect(await project.dispatch({ branch: "feat/one", resume: one })).toBe(
      "Queued one: 2 workers are running.",
    );
    expect((await host()).queue[0]).toMatchObject({ after: null, resume: one });
    await expect(
      project.dispatch({ task: "two", branch: "feat/two", after: "one" }),
    ).rejects.toThrow();
    await hostStop({ run: "test", reason: "Cancelled." }, project.root);
    expect((await host()).queue).toEqual([]);
    expect(
      (await run()).agents
        .filter((agent) => agent.status === "running")
        .map((agent) => agent.name),
    ).toEqual([two, three]);
    await release(2);
    await release(3);
    await project.completed("test", two);
    await project.completed("test", three);
  });

  it("resumes an ongoing batch without a host turn", async () => {
    await gated();
    for (const id of ["one", "two", "three"]) await add(id);
    const one = await send("one", 1);
    const two = await send("two", 2);
    await send("three", 3);
    vi.spyOn(detached, "startDetached").mockResolvedValueOnce();
    await hostResume({ run: "test" }, project.root);
    const record = await host();
    expect(record.resumed).toBe(false);
    const supervisor = runner(record.supervisor ?? "missing");
    const turn = vi.spyOn(supervisor, "turn").mockResolvedValue(false);
    await supervisor.advance();
    expect(turn).not.toHaveBeenCalled();
    await release(1);
    await release(2);
    await project.completed("test", one);
    await project.completed("test", two);
  });

  it("recovers a dead worker before an interrupted host turn", async () => {
    await gated();
    await add("one");
    const one = await send("one", 1);
    await release(1);
    await project.completed("test", one);
    const record = await run();
    const first = record.agents[0];
    if (!first) throw new Error("Missing worker.");
    first.status = "running";
    first.pid = null;
    first.monitor_pid = 2_000_000_000;
    first.reported_at = null;
    await writeRun(project.root, record);
    await updateHost(project.root, "test", (record) => {
      record.resumed = true;
    });
    const supervisor = runner();
    const turn = vi.spyOn(supervisor, "turn").mockResolvedValue(false);
    await supervisor.advance();
    expect(turn.mock.calls[0]?.[1]).toMatchObject({
      why: "resumed",
      agents: [expect.objectContaining({ name: one, status: "failed" })],
    });
    expect(turn.mock.calls[0]?.[1]).not.toHaveProperty("running");
  });

  it("retains waiting slots when replaying a committed slot launch fails", async () => {
    await gated();
    await add("one");
    const one = await send("one", 1);
    await release(1);
    await project.completed("test", one);
    const record = await run();
    const first = record.agents[0];
    if (!first) throw new Error("Missing worker.");
    first.status = "running";
    first.pid = null;
    first.monitor_pid = null;
    first.reported_at = null;
    first.queue_id = "committed";
    first.pending_dispatch = {
      command: ["missing-command"],
      branch: "feat/one",
      resumed: false,
      sent: { file: "sent.txt", excerpt: "task", chars: 4, start: 0, end: 4 },
    };
    await writeRun(project.root, record);
    await updateHost(project.root, "test", (record) => {
      record.queue = [
        {
          id: "waiting",
          after: null,
          task: "two",
          role: "worker",
          branch: "feat/two",
          promptFile: "missing",
        },
      ];
    });
    vi.spyOn(detached, "startDetached").mockRejectedValueOnce(
      new Error("Monitor unavailable."),
    );
    const supervisor = runner();
    await supervisor.advance();
    expect((await host()).queue.map((entry) => entry.id)).toEqual(["waiting"]);
    expect((await host()).queue_break).toBeNull();
    expect((await host()).start_failures).toEqual([]);
    expect((await run()).agents[0]?.status).toBe("failed");
  });

  it("blocks check, standalone and batch merge marks at max_open 1, and reports dirty or deleted branches", async () => {
    const record = await managed();
    await add("one");
    await ensureWorktree(project.root, "feat/one", "feat/parent");
    await project.git(
      "-C",
      join(project.root, ".worktree/feat/one"),
      "commit",
      "--allow-empty",
      "-m",
      "test: sub-ticket change",
    );
    await taskSet("one", "done", { run: "test" }, project.root);
    await writeFile(
      join(project.root, ".fenrir/runs/test/summary.md"),
      "Finished.",
    );
    const supervisor = runner();
    const turn = vi.spyOn(supervisor, "turn").mockResolvedValue(false);
    await supervisor.advance();
    expect(turn.mock.calls[0]?.[1]).toMatchObject({
      why: "reminder",
      gaps: [
        expect.stringContaining("Task one: branch feat/one is not merged"),
      ],
    });
    expect((await hostCheck({ run: "test" }, project.root)).code).toBe(2);
    await expect(mark("merge", { run: "test" }, project.root)).rejects.toThrow(
      "Task one: branch feat/one is not merged",
    );
    await expect(batch("mark merge")).rejects.toThrow(
      "Task one: branch feat/one is not merged",
    );
    await project.git(
      "-C",
      join(project.root, ".worktree/feat/parent"),
      "merge",
      "--ff-only",
      "feat/one",
    );
    await writeFile(
      join(project.root, ".worktree/feat/one/dirty.txt"),
      "Uncommitted.",
    );
    expect(await subTicketReasons(project.root, record, await tasks())).toEqual(
      [expect.stringContaining("uncommitted changes")],
    );
    await taskSet(
      "one",
      "dropped",
      { run: "test", note: "Dropped." },
      project.root,
    );
    expect(await subTicketReasons(project.root, record, await tasks())).toEqual(
      [],
    );
    await taskSet("one", "done", { run: "test" }, project.root);
    const latest = (
      await project.git("rev-parse", "feat/parent")
    ).stdout.trim();
    await project.git(
      "worktree",
      "remove",
      "--force",
      join(project.root, ".worktree/feat/parent"),
    );
    await project.git("branch", "-D", "feat/parent");
    expect(
      (
        await subTicketReasons(
          project.root,
          { ...record, head: latest },
          await tasks(),
        )
      ).some((reason) => reason.includes("not merged")),
    ).toBe(false);
    await project.git(
      "worktree",
      "remove",
      "--force",
      join(project.root, ".worktree/feat/one"),
    );
    await project.git("branch", "-D", "feat/one");
    expect(await subTicketReasons(project.root, record, await tasks())).toEqual(
      [],
    );
  });

  it("replays failures and news after a failed turn, preserving failures added during the next turn", async () => {
    await managed();
    await updateHost(project.root, "test", (record) => {
      record.start_failures = [{ task: "one", reason: "missing prompt" }];
    });
    const result = {
      ok: false,
      session_id: "session",
      message: "Failed",
      denied: [],
      calls: [],
      tools: [],
      permission_mode: null,
    };
    const runTurn = vi.spyOn(turns, "runTurn").mockResolvedValue(result);
    await runner().advance();
    expect((await host()).start_failures).toHaveLength(1);
    await updateHost(project.root, "test", (record) => {
      record.supervisor = "one";
    });
    runTurn.mockImplementationOnce(async () => {
      await updateHost(project.root, "test", (record) => {
        record.start_failures.push({ task: "two", reason: "bad branch" });
      });
      return { ...result, ok: true };
    });
    await runner().advance();
    expect((await host()).start_failures).toEqual([
      { task: "two", reason: "bad branch" },
    ]);
    expect(runTurn.mock.calls[1]?.[0].prompt).toContain(
      "Could not start task one: missing prompt",
    );
  });

  it("starts only the first review in a fresh session, with the review text, and retries its reason", async () => {
    await managed();
    const directory = join(project.root, ".fenrir/runs/test");
    await writeFile(join(directory, "plan.md"), "Plan");
    await appendEvent(project.root, "test", {
      source: "host",
      type: "phase.marked",
      phase: "review",
    });
    expect(needsFreshSession(await host(), await events(), 4)).toBe(false);
    await writeFile(join(directory, "check.md"), "Checks");
    expect(needsFreshSession(await host(), await events(), 4, 6)).toBe(true);
    await updateHost(project.root, "test", (record) => {
      record.start_failures = [{ task: "review", reason: "retry" }];
    });
    const result = {
      ok: false,
      session_id: "new-session",
      message: "Retry",
      denied: [],
      calls: [],
      tools: [],
      permission_mode: null,
    };
    const runTurn = vi.spyOn(turns, "runTurn").mockResolvedValue(result);
    await runner().advance();
    expect(runTurn.mock.calls[0]?.[0].session).toBeNull();
    expect(runTurn.mock.calls[0]?.[0].prompt).toContain(
      "This session continues the run at the review.",
    );
    await appendEvent(project.root, "test", {
      source: "host",
      type: "phase.marked",
      phase: "build",
    });
    await updateHost(project.root, "test", (record) => {
      record.supervisor = "one";
    });
    runTurn.mockResolvedValueOnce({ ...result, ok: true });
    await runner().advance();
    expect(runTurn.mock.calls[1]?.[0].prompt).toContain(
      "This session continues the run at the review.",
    );
    await appendEvent(project.root, "test", {
      source: "host",
      type: "phase.marked",
      phase: "review",
    });
    expect(needsFreshSession(await host(), await events(), 4, 6)).toBe(false);
    expect(freshReason(await events())).toBe("review");
  });

  it("holds successful receipts without a status line and shows waiting slots during an interrupted turn", async () => {
    await managed();
    const at = new Date().toISOString();
    const success: AgentRecord = {
      name: "finished",
      role: "worker",
      kind: "codex",
      session_id: null,
      pid: null,
      worktree: "",
      log: "",
      status: "succeeded",
      exit_code: 0,
      started_at: at,
      ended_at: at,
      reported_at: null,
      final_message_file: "",
    };
    const running = {
      ...success,
      name: "running",
      task: "two",
      status: "running" as const,
    };
    const record = await host();
    expect(
      stepFromRun(
        record,
        [],
        [success, running],
        new Map([[attemptKeyOf(success), "No status line"]]),
      ),
    ).toEqual({ do: "wait", state: "waiting-agent" });
    record.resumed = true;
    record.queue = [
      {
        id: "slot",
        after: null,
        task: "three",
        role: "worker",
        branch: "feat/three",
        promptFile: "prompt",
      },
    ];
    const step = stepFromRun(record, [], [success, running]);
    if (step?.do !== "wake")
      throw new Error("Interrupted turn was not resumed.");
    const prompt = await wakePrompt(record, step.wake, "");
    expect(prompt).toContain("Still running: two (running)");
    expect(prompt).toContain("Waiting for a free slot: three");
  });
});
