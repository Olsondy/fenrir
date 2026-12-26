import {
  appendFile,
  mkdir,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { parse, stringify } from "yaml";
import { createAgyAdapter } from "../src/adapters/agy.js";
import { type DispatchOptions, dispatch } from "../src/commands/dispatch.js";
import { hostAnswer } from "../src/commands/host.js";
import { status } from "../src/commands/status.js";
import { mark, taskAdd, taskSet } from "../src/commands/task.js";
import { watch } from "../src/commands/watch.js";
import { HOME_VARIABLES } from "../src/config/homes.js";
import {
  appendEvent,
  appendEvents,
  formatEvent,
  readEvents,
} from "../src/events/log.js";
import type { NewEvent } from "../src/events/schema.js";
import { type HostRecord, readHost, writeHost } from "../src/host/state.js";
import * as detached from "../src/run/detached.js";
import {
  type AgentRecord,
  readRun,
  readRunOrEmpty,
  withRunLock,
  writeRun,
} from "../src/run/store.js";
import { bundledSkillDir } from "../src/skills/paths.js";
import {
  expectLifecycle,
  setupDispatchProject,
} from "./helpers/dispatch-project.js";
import { holdWorktrees } from "./helpers/slow-worktree.js";

// Dispatching, resuming and the event log, in this process. What the monitor
// records about an agent is in watch.test.ts; dispatch-process.test.ts has the
// checks that need the CLI as a process.
describe("dispatch, status and watch with a fake adapter", () => {
  const project = setupDispatchProject();
  let root: string;
  beforeEach(() => {
    root = project.root;
  });

  async function setHomes(worker?: string, reviewer?: string) {
    const file = join(root, ".fenrir/config.yaml");
    const config = parse(await readFile(file, "utf8"));
    if (worker === undefined) delete config.roles.worker.home;
    else config.roles.worker.home = worker;
    if (reviewer !== undefined) config.roles.reviewer.home = reviewer;
    await writeFile(file, stringify(config));
  }

  function managedHost(): HostRecord {
    const at = new Date().toISOString();
    return {
      run: "test",
      branch: "feat/task",
      base: "main",
      base_commit: "a".repeat(40),
      head: "b".repeat(40),
      after_run: null,
      session_id: null,
      state: "blocked",
      supervisor: null,
      turns: 0,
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
      reason: "no-progress",
      note: null,
      stop: null,
      started_at: at,
      updated_at: at,
    };
  }

  function reworkEvents(attempt: number, agent = "earlier"): NewEvent[] {
    return [
      {
        source: "cli",
        type: "agent.dispatched",
        agent,
        attempt,
        role: "worker",
        kind: "codex",
        branch: "feat/task",
        task: "card",
        resumed: false,
      },
      {
        source: "cli",
        type: "agent.exited",
        agent,
        attempt,
        status: "succeeded",
        exit_code: 0,
        recovered: false,
      },
      {
        source: "host",
        type: "task.status",
        task: "card",
        status: "rework",
        note: "Fix the result.",
      },
    ];
  }

  it.each([false, true])(
    "refuses dispatch and resumes without writes after four send-backs (managed: %s)",
    async (managed) => {
      const start = vi.spyOn(detached, "startDetached").mockResolvedValue();
      onTestFinished(() => start.mockRestore());
      const completedDispatch = async (options: Partial<DispatchOptions>) => {
        const name = await project.dispatch(options);
        const run = await readRun(root, "test");
        const agent = run.agents.find((entry) => entry.name === name);
        if (!agent) throw new Error("Missing dispatched agent.");
        agent.status = "succeeded";
        agent.session_id = "recorded-session";
        agent.ended_at = new Date().toISOString();
        await appendEvent(root, "test", {
          source: "cli",
          type: "agent.exited",
          agent: name,
          attempt: agent.attempt ?? 1,
          status: "succeeded",
          exit_code: 0,
          recovered: false,
        });
        await writeRun(root, run);
        return agent;
      };
      await taskAdd(
        "card",
        { run: "test", title: "Work", owner: "worker" },
        root,
      );
      const history: NewEvent[] = [];
      for (let attempt = 1; attempt <= 3; attempt++)
        history.push(...reworkEvents(attempt));
      await appendEvents(root, "test", history);
      if (managed) {
        await writeHost(root, managedHost());
        await appendEvents(root, "test", [
          {
            source: "cli",
            type: "host.started",
            branch: "feat/task",
            resumed: false,
            level: "full",
          },
          { source: "host", type: "phase.marked", phase: "build" },
        ]);
      }
      const first = await completedDispatch({ task: "card" });
      await writeFile(join(first.worktree, "unchanged.txt"), "Keep this file.");
      await taskSet(
        "card",
        "rework",
        { run: "test", note: "Fourth send-back." },
        root,
      );
      const directory = join(root, ".fenrir/runs/test");
      const snapshot = () =>
        Promise.all([
          ...[
            "events.jsonl",
            "run.json",
            ...(managed ? ["host.json"] : []),
          ].map((file) => readFile(join(directory, file), "utf8")),
          readdir(join(root, ".worktree/feat")),
          readFile(join(first.worktree, "unchanged.txt"), "utf8"),
        ]);
      const refuse = async (count: number) => {
        const before = await snapshot();
        for (const options of [
          { branch: "feat/refused", task: "card" },
          { resume: first.name },
          { resume: first.name, newSession: true },
        ] as const) {
          const result = project.dispatch(options);
          await expect(result).rejects.toThrow(`sent back ${count} times`);
          await expect(result).rejects.toThrow("--owner user --after card");
          expect(await snapshot()).toEqual(before);
        }
        await expect(
          readdir(join(root, ".worktree/feat/refused")),
        ).rejects.toMatchObject({ code: "ENOENT" });
      };
      await refuse(4);
      await taskAdd(
        "question",
        {
          run: "test",
          title: "How to proceed?",
          owner: "user",
          after: ["card"],
        },
        root,
      );
      await writeFile(join(root, "answer.txt"), "Try the revised approach.");
      const answer = async () => {
        await taskSet(
          "question",
          "waiting-user",
          { run: "test", note: "How should the work continue?" },
          root,
        );
        if (managed)
          await hostAnswer(
            { run: "test", task: "question", file: "answer.txt" },
            root,
          );
        else await taskSet("question", "done", { run: "test" }, root);
      };
      if (managed) {
        await taskSet("question", "done", { run: "test" }, root);
        await expect(project.dispatch({ resume: first.name })).rejects.toThrow(
          "sent back 4 times",
        );
      }
      await answer();
      await completedDispatch({ resume: first.name });
      await taskSet(
        "card",
        "rework",
        { run: "test", note: "Fifth send-back." },
        root,
      );
      await refuse(5);
      await answer();
      await completedDispatch({ resume: first.name, newSession: true });
      expect(start).toHaveBeenCalledTimes(3);
    },
  );

  it.each(["fresh", "resume", "new-session"] as const)(
    "refuses --after without writes and rechecks the queued %s dispatch at launch",
    async (kind) => {
      for (const task of ["card", "anchor"])
        await taskAdd(
          task,
          { run: "test", title: task, owner: "worker" },
          root,
        );
      const history: NewEvent[] = [
        { source: "host", type: "phase.marked", phase: "build" },
      ];
      for (let attempt = 1; attempt <= 4; attempt++)
        history.push(...reworkEvents(attempt));
      await appendEvents(root, "test", history);
      const directory = join(root, ".fenrir/runs/test");
      const at = new Date().toISOString();
      const previous: AgentRecord = {
        name: "earlier",
        role: "worker",
        kind: "codex",
        task: "card",
        attempt: 4,
        session_id: "recorded-session",
        pid: null,
        monitor_pid: null,
        worktree: join(root, ".worktree/feat/task"),
        log: join(directory, "logs/earlier.log"),
        final_message_file: join(directory, "messages/earlier.txt"),
        status: "succeeded",
        exit_code: 0,
        started_at: at,
        ended_at: at,
        reported_at: at,
      };
      await writeRun(root, {
        id: "test",
        agents: [
          previous,
          { ...previous, name: "anchor", task: "anchor", attempt: 1 },
        ],
      });
      await writeHost(root, {
        ...managedHost(),
        supervisor: "test-supervisor",
        delivered: ["earlier#4"],
      });
      const options: DispatchOptions = {
        run: "test",
        role: "worker",
        branch: "feat/task",
        promptFile: "task.txt",
        after: "anchor",
        ...(kind === "fresh" ? { task: "card" } : { resume: "earlier" }),
        ...(kind === "new-session" ? { newSession: true } : {}),
      };
      const snapshot = () =>
        Promise.all([
          ...["host.json", "run.json", "events.jsonl"].map((file) =>
            readFile(join(directory, file), "utf8"),
          ),
          readdir(directory, { recursive: true }),
          readdir(root),
        ]);
      const noWorktree = () =>
        expect(readdir(join(root, ".worktree"))).rejects.toMatchObject({
          code: "ENOENT",
        });
      const before = await snapshot();
      await expect(dispatch(options, root)).rejects.toThrow(
        "sent back 4 times",
      );
      expect(await snapshot()).toEqual(before);
      await noWorktree();

      await taskAdd(
        "question",
        {
          run: "test",
          title: "How to proceed?",
          owner: "user",
          after: ["card"],
        },
        root,
      );
      await taskSet(
        "question",
        "waiting-user",
        { run: "test", note: "How should the work continue?" },
        root,
      );
      await writeFile(join(root, "answer.txt"), "Try the revised approach.");
      await hostAnswer(
        { run: "test", task: "question", file: "answer.txt" },
        root,
      );
      expect(await dispatch(options, root)).toBe("Queued card after anchor.");
      await noWorktree();
      expect(await readRun(root, "test")).toMatchObject({
        agents: [previous, { name: "anchor" }],
      });
      const host = await readHost(root, "test");
      const card = host?.queue[0];
      const answered = host?.user_answers.at(-1);
      if (!card || !answered) throw new Error("Missing queued card or answer.");
      expect(card).toMatchObject({
        task: "card",
        after: "anchor",
        ...(kind === "fresh" ? {} : { resume: "earlier" }),
        ...(kind === "new-session" ? { newSession: true } : {}),
      });
      const later = new Date(Date.parse(answered.at) + 1);
      await appendFile(
        join(directory, "events.jsonl"),
        reworkEvents(5)
          .map((event) => formatEvent("test", event, later))
          .join(""),
      );
      const queued = await snapshot();
      const { after: _after, ...launch } = options;
      await expect(
        dispatch(launch, root, { id: card.id, supervisor: "test-supervisor" }),
      ).rejects.toThrow("sent back 5 times");
      expect(await snapshot()).toEqual(queued);
      await noWorktree();
    },
  );

  it.each(["codex", "claude"] as const)(
    "isolates two %s roles and resumes from recorded homes despite changed or removed settings",
    async (kind) => {
      const file = join(root, "homes.yaml");
      const firstPath = join(root, "first-home");
      const secondPath = join(root, "second-home");
      await mkdir(firstPath);
      await mkdir(secondPath);
      await writeFile(
        file,
        stringify({ [kind]: { first: firstPath, second: secondPath } }),
      );
      vi.stubEnv("FENRIR_HOMES_FILE", file);
      vi.stubEnv(HOME_VARIABLES[kind], "inherited-home");
      project.launchArgs = kind === "codex" ? ["-cmodel_provider=relay"] : [];
      await project.configure(kind, kind);
      await setHomes("first", "second");
      const first = await project.completed("test", await project.dispatch());
      const second = await project.completed(
        "test",
        await project.dispatch({ role: "reviewer", branch: "feat/review" }),
      );
      const receipt = async (worktree: string) =>
        JSON.parse(await readFile(join(worktree, "receipt.json"), "utf8"));
      expect((await receipt(first.worktree)).home).toBe(firstPath);
      expect((await receipt(second.worktree)).home).toBe(secondPath);
      expect(first).toMatchObject({
        home: "first",
        home_path: firstPath,
        provider: kind === "codex" ? "relay" : null,
      });
      expect(process.env[HOME_VARIABLES[kind]]).toBe("inherited-home");
      expect(await readdir(firstPath)).toEqual([]);
      expect(await readdir(secondPath)).toEqual([]);
      expect((await receipt(first.worktree)).args).not.toContain(firstPath);
      const events = await readEvents(root, "test");
      expect(
        events.filter((event) => event.type === "agent.dispatched"),
      ).toMatchObject([{ home: "first" }, { home: "second" }]);
      expect(JSON.stringify(events)).not.toContain(firstPath);
      const summary = await status({ run: "test", json: true }, root);
      expect(summary).not.toContain(firstPath);
      expect(summary).not.toContain("home_path");
      expect(summary).not.toContain('"provider"');

      for (const change of ["remap", "remove", "invalid"] as const) {
        await setHomes(change === "remap" ? "second" : undefined);
        if (change === "remap")
          await writeFile(file, stringify({ [kind]: { first: secondPath } }));
        if (change === "remove") await rm(file);
        if (change === "invalid") await writeFile(file, "codex: [");
        const resumed = await project.completed(
          "test",
          await project.dispatch({ resume: first.name }),
        );
        expect(resumed).toMatchObject({ home: "first", home_path: firstPath });
        expect((await receipt(first.worktree)).home).toBe(firstPath);
      }
    },
  );

  it("does not read homes or adopt a newly configured home when resuming an older record", async () => {
    const file = join(root, "homes.yaml");
    vi.stubEnv("FENRIR_HOMES_FILE", file);
    vi.stubEnv("CODEX_HOME", "inherited-home");
    await writeFile(file, "invalid: [");
    const first = await project.completed("test", await project.dispatch());
    expect(first).not.toHaveProperty("home");
    expect(first).not.toHaveProperty("home_path");
    await setHomes("new-home");
    const resumed = await project.completed(
      "test",
      await project.dispatch({ resume: first.name }),
    );
    expect(resumed).not.toHaveProperty("home");
    expect(resumed).not.toHaveProperty("home_path");
    const receipt = JSON.parse(
      await readFile(join(first.worktree, "receipt.json"), "utf8"),
    );
    expect(receipt.home).toBe("inherited-home");
    for (const event of await readEvents(root, "test"))
      expect(event).not.toHaveProperty("home");
  });

  it.each(["undefined", "missing", "file", "invalid"])(
    "refuses a %s home before writing any dispatch state",
    async (failure) => {
      const file = join(root, "homes.yaml");
      const privatePath = join(root, "private-account");
      vi.stubEnv("FENRIR_HOMES_FILE", file);
      if (failure === "file") await writeFile(privatePath, "");
      await writeFile(
        file,
        failure === "invalid"
          ? "codex: ["
          : stringify({
              codex: failure === "undefined" ? {} : { account: privatePath },
            }),
      );
      await setHomes("account");
      const error = await project.dispatch().catch((failure: Error) => failure);
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toContain('Home "account"');
      expect((error as Error).message).toContain('role "worker"');
      expect((error as Error).message).toContain(file);
      expect((error as Error).message).not.toContain(privatePath);
      await expect(
        readdir(join(root, ".fenrir/runs/test")),
      ).rejects.toMatchObject({ code: "ENOENT" });
      await expect(readdir(join(root, ".worktree"))).rejects.toMatchObject({
        code: "ENOENT",
      });
      expect(await readEvents(root, "test")).toEqual([]);
    },
  );

  it.each(["codex", "claude", "agy"])(
    "uses the current %s model and effort on dispatch and resume, preserving earlier events",
    async (kind) => {
      await project.configure(kind, "claude", "model-one", "low");
      const first = await project.completed("test", await project.dispatch());
      const firstArgs = JSON.parse(
        await readFile(join(first.worktree, "receipt.json"), "utf8"),
      ).args;
      expect(firstArgs).toContain("model-one");
      expect(
        firstArgs.slice(
          firstArgs.indexOf("--effort"),
          firstArgs.indexOf("--effort") + 2,
        ),
      ).toEqual(["--effort", "low"]);
      expect(first).toMatchObject({ model: "model-one", effort: "low" });
      const earlier = (await readEvents(root, "test")).filter(
        (event) => event.type === "agent.dispatched",
      );
      expect(earlier).toMatchObject([
        { model: "model-one", effort: "low", attempt: 1 },
      ]);

      await project.configure(kind, "claude", "model-two", "high");
      const second = await project.completed(
        "test",
        await project.dispatch({ resume: first.name }),
      );
      const secondArgs = JSON.parse(
        await readFile(join(second.worktree, "receipt.json"), "utf8"),
      ).args;
      expect(secondArgs).toContain("model-two");
      expect(secondArgs).not.toContain("model-one");
      expect(
        secondArgs.slice(
          secondArgs.indexOf("--effort"),
          secondArgs.indexOf("--effort") + 2,
        ),
      ).toEqual(["--effort", "high"]);
      expect(second).toMatchObject({
        model: "model-two",
        effort: "high",
        attempt: 2,
      });
      expect((await readRun(root, "test")).agents).toMatchObject([
        { model: "model-two", effort: "high" },
      ]);
      const events = (await readEvents(root, "test")).filter(
        (event) => event.type === "agent.dispatched",
      );
      expect(events[0]).toEqual(earlier[0]);
      expect(events[1]).toMatchObject({
        model: "model-two",
        effort: "high",
        resumed: true,
        attempt: 2,
      });

      await project.configure(kind);
      const third = await project.completed(
        "test",
        await project.dispatch({ resume: first.name }),
      );
      expect(third).toMatchObject({ model: null, effort: null, attempt: 3 });
      const { args } = JSON.parse(
        await readFile(join(third.worktree, "receipt.json"), "utf8"),
      ) as { args: string[] };
      expect(args).not.toContain("model-two");
      expect(args.some((arg) => arg.includes("effort"))).toBe(false);
      const final = (await readEvents(root, "test")).filter(
        (event) => event.type === "agent.dispatched",
      );
      expect(final.slice(0, 2)).toEqual(events);
      expect(final[2]).not.toHaveProperty("model");
      expect(final[2]).not.toHaveProperty("effort");
    },
  );

  it.each([
    ["codex", ["-c", 'model_reasoning_effort="high"', "-m", "from-args"]],
    ["claude", ["--effort=high", "--model=from-args"]],
    ["agy", ["--effort", "high", "--model", "from-args"]],
  ] as const)(
    "records %s launch-arg effort once and keeps dispatched model limited to the model key",
    async (kind, launchArgs) => {
      project.launchArgs = [...launchArgs];
      await project.configure(kind);
      let previous: string | undefined;
      for (const attempt of [1, 2]) {
        const agent = await project.completed(
          "test",
          await project.dispatch(previous ? { resume: previous } : {}),
        );
        previous = agent.name;
        const { args } = JSON.parse(
          await readFile(join(agent.worktree, "receipt.json"), "utf8"),
        ) as { args: string[] };
        expect(args.slice(0, launchArgs.length)).toEqual(launchArgs);
        expect(args.filter((arg) => arg.includes("effort"))).toHaveLength(1);
        expect(agent).toMatchObject({ model: null, effort: "high", attempt });
        const event = (await readEvents(root, "test")).find(
          (event) =>
            event.type === "agent.dispatched" && event.attempt === attempt,
        );
        expect(event).toMatchObject({ effort: "high", attempt });
        expect(event).not.toHaveProperty("model");
      }
    },
  );

  it.each(["codex", "claude", "agy"])(
    "omits effort in %s argv and dispatch events when none is configured",
    async (kind) => {
      await project.configure(kind);
      let previous: string | undefined;
      for (const attempt of [1, 2]) {
        const agent = await project.completed(
          "test",
          await project.dispatch(previous ? { resume: previous } : {}),
        );
        previous = agent.name;
        const { args } = JSON.parse(
          await readFile(join(agent.worktree, "receipt.json"), "utf8"),
        ) as { args: string[] };
        expect(args.some((arg) => arg.includes("effort"))).toBe(false);
        expect(agent.effort).toBeNull();
        expect(
          (await readEvents(root, "test")).find(
            (event) =>
              event.type === "agent.dispatched" && event.attempt === attempt,
          ),
        ).not.toHaveProperty("effort");
      }
    },
  );

  it("reuses the worktree and agent identity when resuming a session", async () => {
    const first = await project.completed("test", await project.dispatch());
    const second = await project.completed(
      "test",
      await project.dispatch({ resume: first.name }, first.worktree),
    );
    expect(second.name).toBe(first.name);
    expect(second.session_id).toBe(first.session_id);
    expect(second.worktree).toBe(first.worktree);
    expect(second.final_message_file).not.toBe(first.final_message_file);
    expect(await readFile(second.final_message_file, "utf8")).toBe("resumed");
    expect((await readRun(root, "test")).agents).toHaveLength(1);
    const receipt = JSON.parse(
      await readFile(join(second.worktree, "receipt.json"), "utf8"),
    );
    expect(receipt.args).toContain("resume");
    expect(receipt.args).toContain(first.session_id);
    expect((await project.git("branch", "--show-current")).stdout.trim()).toBe(
      "main",
    );
  });

  it.each([
    [0, "codex", "claude"],
    [1, "claude", "codex"],
    [2, "agy", "codex"],
  ] as const)(
    "selects commands from role kinds in config (%s)",
    async (index, worker, reviewer) => {
      await project.configure(worker, reviewer);
      for (const role of ["worker", "reviewer"]) {
        const agent = await project.completed(
          "swap",
          await project.dispatch({
            role,
            branch: `feat/${role}-${index}`,
            promptFile: "task.txt",
            run: "swap",
          }),
        );
        expect(agent.kind).toBe(role === "worker" ? worker : reviewer);
        const receipt = JSON.parse(
          await readFile(join(agent.worktree, "receipt.json"), "utf8"),
        );
        expect(receipt.kind).toBe(agent.kind);
      }
    },
  );

  it("refuses without a record when the state changed during the preparation", async () => {
    const finished = await project.completed(
      "other",
      await project.dispatch({ branch: "feat/two", run: "other" }),
    );
    await project.git("worktree", "remove", "--force", finished.worktree);
    const held = await holdWorktrees(root, "two");
    const pending = project.dispatch({ branch: "feat/two" });
    // Also handles the refusal until the test looks at it.
    const settled = Promise.allSettled([pending]);
    try {
      await held.two.started();
      await withRunLock(root, () =>
        writeRun(root, {
          id: "other",
          agents: [
            { ...finished, status: "running", pid: null, monitor_pid: null },
          ],
        }),
      );
      await held.two.release();
      await expect(pending).rejects.toThrow("already running");
      expect((await readRunOrEmpty(root, "test")).agents).toEqual([]);
    } finally {
      await held.two.release();
      await settled;
    }
  });

  it("leaves no record and no lock when the preparation fails", async () => {
    await mkdir(join(root, ".worktree/feat/task"), { recursive: true });
    await writeFile(join(root, ".worktree/feat/task/file"), "in the way");
    await expect(project.dispatch()).rejects.toThrow("already exists");
    expect((await readRunOrEmpty(root, "test")).agents).toEqual([]);
    expect(await readdir(join(root, ".fenrir/runs"))).toEqual([]);
  });

  it("checks the branch name without waiting for a lock", async () => {
    const runs = join(root, ".fenrir/runs");
    await mkdir(join(runs, ".state.lock"), { recursive: true });
    await writeFile(join(runs, ".dispatch.lock"), `${process.pid}\n`);
    await expect(
      project.dispatch({ branch: "feat/bad..name" }),
    ).rejects.toThrow("not a valid branch name");
  });

  it("sends the bundled packet for a packet role", async () => {
    await project.configure();
    const file = join(root, ".fenrir/config.yaml");
    await writeFile(
      file,
      (await readFile(file, "utf8")).replace(
        /instructions: worker\.md/,
        "packet: worker",
      ),
    );
    const agent = await project.completed(
      "packet",
      await project.dispatch({ branch: "feat/packet", run: "packet" }),
    );
    const receipt = JSON.parse(
      await readFile(join(agent.worktree, "receipt.json"), "utf8"),
    );
    const packet = await readFile(
      join(bundledSkillDir("fenrir"), "roles", "worker.md"),
      "utf8",
    );
    expect(receipt.stdin).toBe(
      `${packet.trim()}\n\n${await readFile(join(root, "task.txt"), "utf8")}`,
    );
  });

  it.each(["codex", "claude", "agy"])(
    "hands %s a prompt far over the Windows command-line limit on stdin",
    async (kind) => {
      await project.configure(kind);
      const long = `Task.\n${"filler that the agent ignores. ".repeat(1700)}END`;
      await writeFile(join(root, "task.txt"), long);
      const agent = await project.completed(
        "big",
        await project.dispatch({ branch: `feat/big-${kind}`, run: "big" }),
      );
      const receipt = JSON.parse(
        await readFile(join(agent.worktree, "receipt.json"), "utf8"),
      );
      const limits = kind === "agy" ? `${createAgyAdapter().limits}\n\n` : "";
      const prompt = `Follow the worker instructions.\n\n${limits}${long}`;
      expect(prompt.length).toBeGreaterThan(50_000);
      expect(
        kind === "agy"
          ? JSON.parse(receipt.stdin).message.content
          : receipt.stdin,
      ).toBe(prompt);
      expect(receipt.args.join(" ")).not.toContain("filler");
    },
  );

  it.each([
    ["codex", false],
    ["claude", false],
    ["agy", true],
  ] as const)(
    "tells %s about denied commands and files on dispatch, resume and in a new session: %s",
    async (kind, told) => {
      await project.configure(kind);
      let name: string | undefined;
      for (const options of [{}, {}, { newSession: true }]) {
        const agent = await project.completed(
          "test",
          await project.dispatch({
            ...options,
            ...(name ? { resume: name } : {}),
          }),
        );
        name = agent.name;
        const { stdin } = JSON.parse(
          await readFile(join(agent.worktree, "receipt.json"), "utf8"),
        ) as { stdin: string };
        for (const limit of [
          "You cannot run shell commands.",
          "You cannot read files outside your worktree.",
        ])
          expect(stdin.split(limit)).toHaveLength(told ? 2 : 1);
      }
      // The board marks the task's own text, not what fenrir added before it.
      const task = await readFile(join(root, "task.txt"), "utf8");
      for (const event of await readEvents(root, "test")) {
        if (event.type !== "agent.dispatched" || !event.sent) continue;
        const { file, start, end } = event.sent;
        const sent = await readFile(
          join(root, ".fenrir/runs/test/messages", file),
          "utf8",
        );
        expect(sent.slice(start, end)).toBe(task);
      }
    },
  );

  it("attaches status, commits and diff for a reviewer, and refuses a bad base first", async () => {
    await project.configure();
    const agent = await project.completed(
      "review",
      await project.dispatch({
        branch: "feat/review",
        run: "review",
        attachDiff: "main",
      }),
    );
    const receipt = JSON.parse(
      await readFile(join(agent.worktree, "receipt.json"), "utf8"),
    );
    expect(receipt.stdin).toContain("## Review inputs");
    expect(receipt.stdin).toContain("### Worktree status");
    expect(receipt.stdin).toContain("git diff main...HEAD");
    // The run keeps exactly what was sent, and the log marks the prompt in it.
    const events = await readEvents(root, "review");
    const sent = events.find(
      (event) => event.type === "agent.dispatched",
    )?.sent;
    const messages = join(root, ".fenrir/runs/review/messages");
    const kept = await readFile(join(messages, sent?.file ?? ""), "utf8");
    expect(kept).toBe(receipt.stdin);
    const prompt = await readFile(join(root, "task.txt"), "utf8");
    expect(kept.slice(sent?.start, sent?.end)).toBe(prompt);
    expect(sent).toMatchObject({ excerpt: prompt, chars: prompt.length });
    const reply = events.find((event) => event.type === "agent.exited")?.reply;
    expect(await readFile(join(messages, reply?.file ?? ""), "utf8")).toBe(
      reply?.excerpt,
    );
    // Nothing but the fake agent's own receipt was written to the worktree.
    expect(
      (
        await project.git("-C", agent.worktree, "status", "--short")
      ).stdout.trim(),
    ).toBe("?? receipt.json");

    for (const base of ["--output=x", "no-such-branch"]) {
      await expect(
        project.dispatch({
          branch: "feat/refused",
          run: "refused",
          attachDiff: base,
        }),
      ).rejects.toThrow("--attach-diff");
    }
    await expect(readRun(root, "refused")).rejects.toThrow();
  });

  it("leaves what Git tracks to the project", async () => {
    const before = await readFile(join(root, ".git/info/exclude"), "utf8");
    await project.completed("local", await project.dispatch({ run: "local" }));
    expect(await readFile(join(root, ".git/info/exclude"), "utf8")).toBe(
      before,
    );
    const visible = await project.git(
      "ls-files",
      "--others",
      "--exclude-standard",
      ".fenrir",
    );
    expect(visible.stdout).toContain(".fenrir/runs/local/run.json");
    expect(visible.stdout).toContain(".fenrir/runs/local/events.jsonl");
    expect(visible.stdout).not.toContain(".gitignore");
  });

  it("records lifecycle, activity and the task of every attempt in the event log", async () => {
    expect(
      await taskAdd(
        "card",
        { run: "events", title: "Parsers", owner: "worker" },
        root,
      ),
    ).toBe("Added task card to run events.");
    const first = await project.completed(
      "events",
      await project.dispatch({ run: "events", task: "card" }),
    );
    expect(first).toMatchObject({ attempt: 1, task: "card" });
    expect((await watch({ run: "events" }, root)).code).toBe(0);
    const lifecycle = (await readEvents(root, "events"))
      .filter((event) => event.source !== "host")
      .map((event) => event.type);
    expect(lifecycle[0]).toBe("agent.dispatched");
    expect(lifecycle.slice(1, 3)).toEqual(["agent.started", "agent.session"]);
    expect(lifecycle.slice(3, -2)).not.toHaveLength(0);
    expect(new Set(lifecycle.slice(3, -2))).toEqual(
      new Set(["agent.activity", "agent.usage"]),
    );
    expect(lifecycle.slice(-2)).toEqual(["agent.exited", "agent.reported"]);
    await expectLifecycle(root, "events", first.name);

    const second = await project.completed(
      "events",
      await project.dispatch({ run: "events", resume: first.name }),
    );
    expect(second).toMatchObject({ attempt: 2, task: "card" });
    await expectLifecycle(root, "events", first.name, 2);
    // Codex reports session totals; each attempt keeps only its own usage.
    const usage = (attempt: number) =>
      readEvents(root, "events").then((events) =>
        events.flatMap((event) =>
          event.type === "agent.usage" && event.attempt === attempt
            ? [event.usage]
            : [],
        ),
      );
    expect((await usage(1)).at(-1)).toEqual({
      input_tokens: 100,
      cached_input_tokens: 40,
      output_tokens: 10,
    });
    expect((await usage(2)).at(-1)).toEqual({
      input_tokens: 150,
      cached_input_tokens: 60,
      output_tokens: 20,
    });
    const totals = JSON.parse(
      await status({ run: "events", json: true }, root),
    );
    expect(totals.agents[0]).toMatchObject({ model: null });
    expect(totals.agents[0].usage).toEqual((await usage(2)).at(-1));
    expect(totals.usage).toEqual({
      input_tokens: 250,
      cached_input_tokens: 100,
      output_tokens: 30,
    });
    const text = (await status({ run: "events" }, root)).split("\n");
    const [header = "", row = ""] = text.slice(1, 3);
    expect(header.split("\t")).toEqual([
      "AGENT",
      "ROLE",
      "KIND",
      "MODEL",
      "STATUS",
      "ELAPSED",
      "TOKENS",
      "EXIT CODE",
      "LOG",
    ]);
    expect(row.split("\t")).toHaveLength(9);
    expect(row.split("\t").slice(3, 4)).toEqual(["vendor default"]);
    expect(row.split("\t")[6]).toBe("in 150 out 20");
    expect(text).toContain("Usage: in 250 out 30");
    const dispatched = (await readEvents(root, "events")).filter(
      (event) => event.type === "agent.dispatched",
    );
    expect(dispatched.at(-1)).toMatchObject({
      agent: first.name,
      attempt: 2,
      task: "card",
      resumed: true,
    });
    const state = JSON.parse(await status({ run: "events", json: true }, root));
    expect(state.tasks).toMatchObject([
      {
        id: "card",
        status: "checking",
        attempts: [{ attempt: 1 }, { attempt: 2 }],
      },
    ]);

    expect(
      await taskAdd(
        "other",
        { run: "events", title: "Other", owner: "host" },
        root,
      ),
    ).toBe("Added task other to run events.");
    await expect(
      project.dispatch({ run: "events", resume: first.name, task: "other" }),
    ).rejects.toThrow("stays on its task");
    await expect(
      project.dispatch({ branch: "feat/next", run: "events", task: "nope" }),
    ).rejects.toThrow("fenrir task add");
  });

  it("resumes a finished worker task after a review sends it back", async () => {
    for (const [id, title, owner, after] of [
      ["card-1", "Card", "worker", []],
      ["review-1", "Review one", "host", ["card-1"]],
      ["review-2", "Review two", "host", ["review-1", "card-1"]],
    ] as const) {
      expect(
        await taskAdd(
          id,
          { run: "share", title, owner, after: [...after] },
          root,
        ),
      ).toBe(`Added task ${id} to run share.`);
    }
    const planned = JSON.parse(
      await status({ run: "share", json: true }, root),
    );
    expect(planned.tasks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "card-1", status: "ready" }),
        expect.objectContaining({ id: "review-1", status: "planned" }),
        expect.objectContaining({ id: "review-2", status: "planned" }),
      ]),
    );

    const first = await project.completed(
      "share",
      await project.dispatch({ run: "share", task: "card-1" }),
    );
    expect(first).toMatchObject({ attempt: 1, task: "card-1" });
    const checked = JSON.parse(
      await status({ run: "share", json: true }, root),
    );
    const checkedCard = checked.tasks.find(
      (task: { id: string }) => task.id === "card-1",
    );
    expect(checkedCard).toMatchObject({ id: "card-1", status: "checking" });
    expect(
      checkedCard.attempts.map(
        (attempt: { attempt: number }) => attempt.attempt,
      ),
    ).toEqual([1]);

    expect(await taskSet("card-1", "done", { run: "share" }, root)).toBe(
      "Task card-1 is done in run share.",
    );
    expect(
      await taskSet(
        "review-1",
        "done",
        {
          run: "share",
          verdict: "needs_changes",
          note: "Fix the parser edge case.",
        },
        root,
      ),
    ).toBe("Task review-1 is done in run share.");
    await expect(mark("merge", { run: "share" }, root)).rejects.toThrow(
      "asked for changes",
    );

    expect(
      await taskSet(
        "card-1",
        "rework",
        { run: "share", by: "review-1", note: "Address the review finding." },
        root,
      ),
    ).toBe("Task card-1 is rework in run share.");
    const resumed = await project.completed(
      "share",
      await project.dispatch(
        { run: "share", resume: first.name },
        first.worktree,
      ),
    );
    expect(resumed).toMatchObject({
      name: first.name,
      session_id: first.session_id,
      attempt: 2,
      task: "card-1",
    });
    const afterResume = JSON.parse(
      await status({ run: "share", json: true }, root),
    );
    const resumedCard = afterResume.tasks.find(
      (task: { id: string }) => task.id === "card-1",
    );
    expect(resumedCard).toMatchObject({ id: "card-1", status: "checking" });
    expect(
      resumedCard.attempts.map(
        (attempt: { attempt: number }) => attempt.attempt,
      ),
    ).toEqual([1, 2]);
    expect(
      afterResume.tasks.find((task: { id: string }) => task.id === "review-2"),
    ).toMatchObject({ status: "planned" });
    expect(
      (await readEvents(root, "share")).filter(
        (event) =>
          event.type === "agent.dispatched" && event.agent === first.name,
      ),
    ).toMatchObject([
      { task: "card-1", attempt: 1 },
      { task: "card-1", attempt: 2, resumed: true },
    ]);

    expect(await taskSet("card-1", "done", { run: "share" }, root)).toBe(
      "Task card-1 is done in run share.",
    );
    const reviewReady = JSON.parse(
      await status({ run: "share", json: true }, root),
    );
    const doneCard = reviewReady.tasks.find(
      (task: { id: string }) => task.id === "card-1",
    );
    expect(doneCard).toMatchObject({ id: "card-1", status: "done" });
    expect(
      doneCard.attempts.map((attempt: { attempt: number }) => attempt.attempt),
    ).toEqual([1, 2]);
    expect(
      reviewReady.tasks.find((task: { id: string }) => task.id === "review-2"),
    ).toMatchObject({ status: "ready" });
    await expect(mark("merge", { run: "share" }, root)).rejects.toThrow(
      "asked for changes",
    );

    expect(
      await taskSet(
        "review-2",
        "done",
        { run: "share", verdict: "passed" },
        root,
      ),
    ).toBe("Task review-2 is done in run share.");
    expect(await mark("merge", { run: "share" }, root)).toBe(
      "Run share is in phase merge.",
    );
  });

  it("dispatches while another run has only host records", async () => {
    expect(await mark("plan", { run: "planning" }, root)).toBe(
      "Run planning is in phase plan.",
    );
    const agent = await project.completed(
      "busy",
      await project.dispatch({ run: "busy" }),
    );
    expect(agent.status).toBe("succeeded");
    expect(
      JSON.parse(await status({ run: "planning", json: true }, root)),
    ).toEqual({ run: "planning", agents: [] });
  });

  it("reports a failed dispatch record without inventing an exit", async () => {
    await mkdir(join(root, ".fenrir/runs/unlogged/events.jsonl"), {
      recursive: true,
    });
    const failure = await project.dispatch({ run: "unlogged" }).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).not.toContain(
      "could not record the failed start",
    );
    expect((await readRun(root, "unlogged")).agents[0]?.status).toBe("failed");
  });

  it("rejects overlapping agents in a worktree, including across runs", async () => {
    project.launchArgs = [`--fake-gate=${join(root, "release")}`];
    await project.configure();
    const first = await project.dispatch();
    await expect(project.dispatch({ resume: first })).rejects.toThrow(
      "still running",
    );
    await expect(project.dispatch({ run: "other" })).rejects.toThrow(
      "already running",
    );
  });

  it("rejects resume without a session id or with a different role, kind or branch", async () => {
    project.launchArgs = ["--fake-no-session"];
    await project.configure();
    const first = await project.completed("test", await project.dispatch());
    await expect(project.dispatch({ resume: first.name })).rejects.toThrow(
      "no session id",
    );
    project.launchArgs = [];
    await project.configure();
    const second = await project.completed("test", await project.dispatch());
    await expect(
      project.dispatch({ branch: "feat/other", resume: second.name }),
    ).rejects.toThrow("original worktree");
    await project.configure("claude");
    await expect(project.dispatch({ resume: second.name })).rejects.toThrow(
      "original role and agent kind",
    );
  });
});
