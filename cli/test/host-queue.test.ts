import { fork } from "node:child_process";
import {
  appendFile,
  mkdir,
  readdir,
  readFile,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { describe, expect, it, vi } from "vitest";
import { stringify } from "yaml";
import { getAdapter } from "../src/adapters/index.js";
import { dispatch } from "../src/commands/dispatch.js";
import { hostResume, hostStop } from "../src/commands/host.js";
import { status } from "../src/commands/status.js";
import { loadConfig } from "../src/config/index.js";
import { appendEvent, formatEvent, readEvents } from "../src/events/log.js";
import type { NewEvent } from "../src/events/schema.js";
import { beat, readHost, writeHost } from "../src/host/state.js";
import { processExists } from "../src/run/process.js";
import {
  type AgentRecord,
  readRunOrEmpty,
  withDispatchLock,
  withRunLock,
  writeRun,
} from "../src/run/store.js";
import type { WorkerTask } from "../src/run/worker.js";
import { setupHostProject } from "./helpers/host-project.js";
import { within } from "./helpers/timing.js";

describe("a managed queue of cards", () => {
  const project = setupHostProject();
  const directory = () => join(project.root, ".fenrir/runs/garden");
  const starts = async () =>
    (await readFile(join(project.root, "starts"), "utf8")).trim().split("\n");
  const run = () => readRunOrEmpty(project.root, "garden");
  const gated = async () => {
    project.launchArgs = [
      `--fake-card-gates=${join(project.root, "gate")}`,
      `--fake-chain-log=${join(project.root, "starts")}`,
    ];
    await project.configure();
  };
  const release = async (...cards: number[]) => {
    for (const card of cards)
      await writeFile(join(project.root, `gate-${card}`), "");
  };
  const until = async (predicate: () => Promise<boolean>) => {
    const deadline = Date.now() + within(0.6);
    while (!(await predicate())) {
      if (Date.now() >= deadline)
        throw new Error("The queue did not reach the expected state.");
      await setTimeout(20);
    }
  };
  const ready = async (state = "waiting-agent") =>
    until(async () => {
      const host = await readHost(project.root, "garden");
      return host?.state === state && host.queue.length === 2;
    });
  const firstCardSettled = async () =>
    until(async () => {
      const first = (await run()).agents[0];
      return (
        !!first?.session_id &&
        (await readEvents(project.root, "garden")).some(
          (event) =>
            event.type === "agent.activity" &&
            event.agent === first.name &&
            event.state === "completed",
        )
      );
    });

  it("refuses --after without writes and checks a queued resume again at launch", async () => {
    await gated();
    await project.start("queue");
    await ready();
    await firstCardSettled();
    await withRunLock(project.root, async () => {
      const record = await run();
      const first = record.agents[0];
      const host = await readHost(project.root, "garden");
      if (!first || !host) throw new Error("Missing host or first agent.");
      record.agents.push({
        ...first,
        name: "agent-old",
        task: "old",
        attempt: 4,
        status: "succeeded",
        session_id: "old-session",
        pid: null,
        monitor_pid: null,
        reported_at: new Date().toISOString(),
      });
      host.delivered.push("agent-old#4");
      await appendEvent(project.root, "garden", {
        source: "host",
        type: "task.added",
        task: "old",
        title: "Earlier work",
        owner: "worker",
        after: [],
      });
      await writeRun(project.root, record);
      await writeHost(project.root, host);
    });
    const round = async (attempt: number) => {
      const events: NewEvent[] = [
        {
          source: "cli",
          type: "agent.dispatched",
          agent: "agent-old",
          attempt,
          role: "worker",
          kind: "codex",
          branch: "feat/chain",
          task: "old",
          resumed: true,
        },
        {
          source: "cli",
          type: "agent.exited",
          agent: "agent-old",
          attempt,
          status: "succeeded",
          exit_code: 0,
          recovered: false,
        },
        {
          source: "host",
          type: "task.status",
          task: "old",
          status: "rework",
          note: "Fix the result.",
        },
      ];
      const at = new Date(`2026-01-01T00:00:0${attempt}.000Z`);
      await appendFile(
        join(directory(), "events.jsonl"),
        events.map((event) => formatEvent("garden", event, at)).join(""),
      );
    };
    for (let attempt = 1; attempt <= 4; attempt++) await round(attempt);
    const options = {
      run: "garden",
      role: "worker",
      branch: "feat/chain",
      promptFile: "requirement.txt",
      after: "card3",
    };
    const snapshot = () =>
      Promise.all(
        ["host.json", "run.json", "events.jsonl"].map((file) =>
          readFile(join(directory(), file), "utf8"),
        ),
      );
    const before = await snapshot();
    for (const extra of [
      { task: "old" },
      { resume: "agent-old" },
      { resume: "agent-old", newSession: true },
    ]) {
      await expect(
        dispatch({ ...options, ...extra }, project.root),
      ).rejects.toThrow("sent back 4 times");
      expect(await snapshot()).toEqual(before);
    }
    await withRunLock(project.root, async () => {
      await appendEvent(project.root, "garden", {
        source: "host",
        type: "task.added",
        task: "question",
        title: "How to proceed?",
        owner: "user",
        after: ["old"],
      });
      const host = await readHost(project.root, "garden");
      if (!host) throw new Error("Missing host.");
      host.user_answers.push({
        task: "question",
        at: "2026-01-01T00:00:04.000Z",
      });
      await writeHost(project.root, host);
    });
    expect(
      await dispatch({ ...options, resume: "agent-old" }, project.root),
    ).toBe("Queued old after card3.");
    await round(5);
    await release(1, 2, 3);
    expect((await project.wait()).state).toBe("waiting-user");
    expect(await starts()).toEqual(["1", "2", "3"]);
    expect(
      (await run()).agents.find((agent) => agent.name === "agent-old")?.attempt,
    ).toBe(4);
    const events = await readEvents(project.root, "garden");
    expect(
      events.filter(
        (event) =>
          event.type === "agent.dispatched" && event.agent === "agent-old",
      ),
    ).toHaveLength(5);
    const news = (await project.prompts()).at(-1)?.prompt;
    expect(news).toContain("sent back 5 times");
    expect(news).toContain("Tasks not started: old");
  });

  it.each(["requested", "home", "provider"] as const)(
    "decides a queued %s hand-over at launch and keeps the agent's task",
    async (reason) => {
      const oldHome = join(project.root, "old-home");
      const presentHome = join(project.root, "present-home");
      const homes = join(project.root, "homes.yaml");
      await mkdir(oldHome);
      await mkdir(presentHome);
      await writeFile(
        homes,
        stringify({ codex: { old: oldHome, present: presentHome } }),
      );
      vi.stubEnv("FENRIR_HOMES_FILE", homes);
      vi.stubEnv("CODEX_HOME", "inherited-home");
      project.roleHome = "old";
      await gated();
      await project.start("queue");
      await ready();
      await withRunLock(project.root, async () => {
        const record = await run();
        const first = record.agents[0];
        const host = await readHost(project.root, "garden");
        if (!first || !host) throw new Error("Missing host or first agent.");
        record.agents.push({
          ...first,
          name: "agent-old",
          task: "old",
          status: "succeeded",
          session_id: reason === "requested" ? null : "old-session",
          provider: null,
          pid: null,
          monitor_pid: null,
        });
        host.delivered.push("agent-old#1");
        await appendEvent(project.root, "garden", {
          source: "host",
          type: "task.added",
          task: "old",
          title: "Earlier work",
          owner: "worker",
          after: [],
        });
        await writeRun(project.root, record);
        await writeHost(project.root, host);
      });
      // Queue while the recorded home and provider still match.
      await dispatch(
        {
          run: "garden",
          role: "worker",
          branch: "feat/chain",
          promptFile: "requirement.txt",
          resume: "agent-old",
          after: "card3",
          ...(reason === "requested" ? { newSession: true } : {}),
        },
        project.root,
      );
      const queued = (await readHost(project.root, "garden"))?.queue.at(-1);
      expect(queued?.resume).toBe("agent-old");
      if (reason === "requested") expect(queued?.newSession).toBe(true);
      expect(
        (await run()).agents.find((agent) => agent.name === "agent-old")
          ?.attempt,
      ).toBe(1);
      // Only changes made after queueing make automatic resume impossible.
      if (reason !== "provider") await rm(oldHome, { recursive: true });
      project.roleHome = reason === "home" ? "present" : undefined;
      project.launchArgs.push("-cmodel_provider=present");
      await project.configure();
      await release(1, 2, 3);
      expect((await project.wait()).state).toBe("waiting-user");
      const agent = (await run()).agents.find(
        (entry) => entry.name === "agent-old",
      );
      expect(agent).toMatchObject({
        attempt: 2,
        task: "old",
        provider: "present",
        session_id: "fake-session",
        status: "succeeded",
      });
      if (reason === "home")
        expect(agent).toMatchObject({
          home: "present",
          home_path: presentHome,
        });
      else {
        expect(agent).not.toHaveProperty("home");
        expect(agent).not.toHaveProperty("home_path");
      }
      const receipt = JSON.parse(
        await readFile(
          join(project.root, ".worktree/feat/chain/receipt.json"),
          "utf8",
        ),
      );
      expect(receipt.args).not.toContain("resume");
      expect(receipt.home).toBe(
        reason === "home" ? presentHome : "inherited-home",
      );
      expect(receipt.stdin).toContain("This message is not available.");
      const event = (await readEvents(project.root, "garden")).find(
        (entry) =>
          entry.type === "agent.dispatched" && entry.agent === "agent-old",
      );
      expect(event).toMatchObject({
        attempt: 2,
        resumed: false,
        new_session: reason,
        task: "old",
      });
    },
  );

  it("sets the named home for every queued card and omits its path from host snapshots", async () => {
    const home = join(project.root, "account");
    const homes = join(project.root, "homes.yaml");
    await mkdir(home);
    await writeFile(homes, stringify({ codex: { account: home } }));
    vi.stubEnv("FENRIR_HOMES_FILE", homes);
    project.roleHome = "account";
    await gated();
    await project.start("queue");
    await ready();
    for (const card of [1, 2, 3]) {
      // The fake agent writes its receipt before it reports a session id.
      await until(async () =>
        (await run()).agents.some(
          (agent) => agent.task === `card${card}` && !!agent.session_id,
        ),
      );
      expect(await starts()).toContain(String(card));
      const receipt = JSON.parse(
        await readFile(
          join(project.root, ".worktree/feat/chain/receipt.json"),
          "utf8",
        ),
      );
      expect(receipt.home).toBe(home);
      const host = await readFile(join(directory(), "host.json"), "utf8");
      expect(host).not.toContain(home);
      expect(host).not.toContain("home_path");
      expect(
        JSON.stringify(await readEvents(project.root, "garden")),
      ).not.toContain(home);
      expect(
        await status({ run: "garden", json: true }, project.root),
      ).not.toContain(home);
      await release(card);
    }
    await project.wait();
    expect((await run()).agents).toMatchObject([
      { home: "account", home_path: home },
      { home: "account", home_path: home },
      { home: "account", home_path: home },
    ]);
    expect(
      (await readEvents(project.root, "garden")).filter(
        (event) => event.type === "agent.dispatched",
      ),
    ).toMatchObject([
      { home: "account" },
      { home: "account" },
      { home: "account" },
    ]);
    expect(
      await readFile(join(directory(), "host.json"), "utf8"),
    ).not.toContain("home_path");
  });

  it("refuses bad homes before adding an --after entry or changing run state", async () => {
    const homes = join(project.root, "homes.yaml");
    const path = join(project.root, "private-account");
    vi.stubEnv("FENRIR_HOMES_FILE", homes);
    await gated();
    await project.start("queue");
    await ready();
    await firstCardSettled();
    await appendEvent(project.root, "garden", {
      source: "host",
      type: "task.added",
      task: "card4",
      title: "Fourth",
      owner: "worker",
      after: [],
    });
    project.roleHome = "account";
    await project.configure();
    const snapshot = async () =>
      Promise.all(
        ["host.json", "run.json", "events.jsonl"].map((name) =>
          readFile(join(directory(), name), "utf8"),
        ),
      );
    const before = await snapshot();
    for (const failure of ["undefined", "missing", "file", "invalid"]) {
      if (failure === "file") await writeFile(path, "");
      await writeFile(
        homes,
        failure === "invalid"
          ? "codex: ["
          : stringify({
              codex: failure === "undefined" ? {} : { account: path },
            }),
      );
      const error = await dispatch(
        {
          run: "garden",
          role: "worker",
          branch: "feat/chain",
          promptFile: "requirement.txt",
          task: "card4",
          after: "card3",
        },
        project.root,
      ).catch((failure: Error) => failure);
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toContain('Home "account"');
      expect((error as Error).message).toContain('role "worker"');
      expect((error as Error).message).toContain(homes);
      expect((error as Error).message).not.toContain(path);
      expect(await snapshot()).toEqual(before);
    }
    project.roleHome = undefined;
    await project.configure();
    await release(1, 2, 3);
    await project.wait();
  });

  it("refuses unusable present homes before queueing a requested new session", async () => {
    const homes = join(project.root, "homes.yaml");
    const missingHome = join(project.root, "missing-home");
    const worktree = join(project.root, ".worktree/feat/chain");
    vi.stubEnv("FENRIR_HOMES_FILE", homes);
    await gated();
    await project.start("queue");
    await ready();
    await firstCardSettled();
    await withRunLock(project.root, async () => {
      const record = await run();
      const first = record.agents[0];
      const host = await readHost(project.root, "garden");
      if (!first || !host) throw new Error("Missing host or first agent.");
      record.agents.push({
        ...first,
        name: "agent-old",
        task: "old",
        status: "succeeded",
        session_id: "old-session",
        pid: null,
        monitor_pid: null,
        reported_at: new Date().toISOString(),
      });
      host.delivered.push("agent-old#1");
      await appendEvent(project.root, "garden", {
        source: "host",
        type: "task.added",
        task: "old",
        title: "Earlier work",
        owner: "worker",
        after: [],
      });
      await writeRun(project.root, record);
      await writeHost(project.root, host);
    });
    project.roleHome = "present";
    await project.configure();
    const snapshot = async () => ({
      files: await Promise.all(
        ["host.json", "run.json", "events.jsonl"].map((file) =>
          readFile(join(directory(), file), "utf8"),
        ),
      ),
      worktree: await readdir(worktree),
      registered: (await project.git("worktree", "list", "--porcelain", "-z"))
        .stdout,
    });
    const options = {
      run: "garden",
      role: "worker",
      branch: "feat/chain",
      promptFile: "requirement.txt",
      task: "old",
      after: "card3",
    };
    for (const content of [
      "codex: {}",
      stringify({ codex: { present: missingHome } }),
      "codex: [",
    ]) {
      await writeFile(homes, content);
      const before = await snapshot();
      const expected = await dispatch(options, project.root).catch(
        (error: Error) => error,
      );
      const error = await dispatch(
        { ...options, resume: "agent-old", newSession: true },
        project.root,
      ).catch((error: Error) => error);
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toContain('Home "present"');
      expect((error as Error).message).toBe((expected as Error).message);
      expect(await snapshot()).toEqual(before);
    }
    project.roleHome = undefined;
    await project.configure();
    await release(1, 2, 3);
    await project.wait();
  });

  it("runs three cards in order, holds an answer, and wakes once with all results", async () => {
    await gated();
    await project.start("queue-answer");
    await ready("waiting-user");
    expect(await project.wait()).toMatchObject({
      state: "waiting-user",
      questions: [{ task: "during" }],
    });
    expect(await starts()).toEqual(["1"]);
    const host = await readHost(project.root, "garden");
    expect(host?.supervisor).not.toBeNull();
    expect(host?.queue.map((card) => card.task)).toEqual(["card2", "card3"]);
    expect(host?.queue.every((card) => isAbsolute(card.promptFile))).toBe(true);
    await project.answer("during");
    await until(
      async () =>
        (await readHost(project.root, "garden"))?.state === "waiting-agent",
    );
    expect(await readHost(project.root, "garden")).toMatchObject({
      supervisor: host?.supervisor,
      answers: [{ task: "during" }],
    });
    expect(await project.prompts()).toHaveLength(2);
    await release(1);
    await until(async () => (await starts()).includes("2"));
    expect(await starts()).toEqual(["1", "2"]);
    expect(await project.prompts()).toHaveLength(2);
    await release(2);
    await until(async () => (await starts()).includes("3"));
    expect(await project.prompts()).toHaveLength(2);
    await release(3);
    expect((await project.wait()).state).toBe("waiting-user");
    const prompts = await project.prompts();
    expect(prompts).toHaveLength(3);
    expect(prompts[2]?.prompt.match(/Agent agent-/g)).toHaveLength(3);
    expect(prompts[2]?.prompt).toContain("answered task during");
    expect(await starts()).toEqual(["1", "2", "3"]);
    expect(
      (await run()).agents.every((agent) => agent.reported_at !== null),
    ).toBe(true);
  });

  it.each(["queue-corrections", "queue-deleted-corrections"])(
    "queues corrections in the very turn given the results or break: %s",
    async (script) => {
      await gated();
      await release(1, 2, 3);
      await project.start(script);
      const broken = script.includes("deleted");
      expect((await project.wait()).questions[0]?.text).toBe(
        "Inspect corrected chain results?",
      );
      const seen = JSON.parse(
        await readFile(join(directory(), "corrections-started"), "utf8"),
      );
      expect(seen).toMatchObject({ turn: 3, delivered: [], news: { turn: 3 } });
      expect(seen.news.agents).toHaveLength(broken ? 1 : 3);
      expect(seen.queue_break !== null).toBe(broken);
      expect(await starts()).toEqual(
        broken ? ["1", "1", "2", "3"] : ["1", "2", "3", "1", "2", "3"],
      );
      expect(
        (await run()).agents.map((agent) => [agent.task, agent.attempt]),
      ).toEqual(
        broken
          ? [
              ["card1", 2],
              ["card2", 1],
              ["card3", 1],
            ]
          : [
              ["card1", 2],
              ["card2", 2],
              ["card3", 2],
            ],
      );
      const events = (await readEvents(project.root, "garden")).filter(
        (event) => event.type === "agent.dispatched",
      );
      expect(events).toHaveLength(broken ? 4 : 6);
      expect(
        new Set(events.map((event) => `${event.agent}#${event.attempt}`)).size,
      ).toBe(events.length);
      const prompts = await project.prompts();
      expect(prompts).toHaveLength(4);
      expect(prompts[2]?.prompt.match(/Agent agent-/g)).toHaveLength(
        broken ? 1 : 3,
      );
      expect(prompts[3]?.prompt.match(/Agent agent-/g)).toHaveLength(3);
    },
  );

  it.each([false, true])(
    "uses news without a turn pid only while its supervisor is active (interrupted: %s)",
    async (interrupted) => {
      await gated();
      await release(1, 2, 3);
      await project.start("queue");
      await project.wait();
      const agents = (await run()).agents;
      const first = agents.find((agent) => agent.task === "card1");
      const second = agents.find((agent) => agent.task === "card2");
      if (!first || !second) throw new Error("Missing chain results.");
      await dispatch(
        {
          run: "garden",
          role: "worker",
          branch: "feat/chain",
          promptFile: "requirement.txt",
          resume: first.name,
        },
        project.root,
      );
      await withRunLock(project.root, async () => {
        const host = await readHost(project.root, "garden");
        if (!host) throw new Error("Missing host.");
        host.state = "running";
        host.supervisor = "active-turn";
        host.turns += 1;
        host.turn = null;
        host.delivered = [];
        host.turn_news = {
          turn: host.turns,
          agents: agents.map((agent) => `${agent.name}#${agent.attempt}`),
          queue_break: null,
        };
        await writeHost(project.root, host);
        await beat(project.root, "garden");
      });
      if (interrupted) await utimes(join(directory(), "host.beat"), 0, 0);
      try {
        const queued = dispatch(
          {
            run: "garden",
            role: "worker",
            branch: "feat/chain",
            promptFile: "requirement.txt",
            resume: second.name,
            after: "card1",
          },
          project.root,
        );
        if (interrupted) await expect(queued).rejects.toThrow("already");
        else {
          await expect(queued).resolves.toBe("Queued card2 after card1.");
          const host = await readHost(project.root, "garden");
          expect(host?.turn).toBeNull();
          expect(host?.turn_news?.agents).toContain(`${second.name}#1`);
          expect(host?.delivered).toEqual([]);
        }
      } finally {
        await withRunLock(project.root, async () => {
          const host = await readHost(project.root, "garden");
          if (!host) throw new Error("Missing host.");
          host.supervisor = null;
          host.state = "waiting-user";
          await writeHost(project.root, host);
        });
      }
    },
  );

  it.each([
    "queue-corrections-fail",
    "queue-deleted-corrections-fail",
    "queue-corrections-interrupt",
  ])(
    "replays uncommitted news and preserves queued attempts after a turn fails or is interrupted: %s",
    async (script) => {
      await gated();
      await release(1, 2, 3);
      await project.start(script);
      const interrupted = script.endsWith("-interrupt");
      if (interrupted) {
        await until(async () =>
          readFile(join(directory(), "interrupt-ready"), "utf8").then(
            () => true,
            (error: NodeJS.ErrnoException) => {
              if (error.code === "ENOENT") return false;
              throw error;
            },
          ),
        );
        const host = await readHost(project.root, "garden");
        if (!host?.turn) throw new Error("Missing interrupted turn.");
        const beat = join(directory(), "host.beat");
        const supervisor = Number(await readFile(beat, "utf8"));
        const turnPid = host.turn.pid;
        process.kill(supervisor, "SIGKILL");
        process.kill(turnPid, "SIGKILL");
        await until(
          async () => !processExists(supervisor) && !processExists(turnPid),
        );
        await utimes(beat, 0, 0);
        const { recoverSupervisorLocks } = await import("../src/run/store.js");
        await recoverSupervisorLocks(project.root, supervisor);
      } else expect((await project.wait()).reason).toBe("turn-failed");
      const seen = JSON.parse(
        await readFile(join(directory(), "corrections-started"), "utf8"),
      );
      const before = await readHost(project.root, "garden");
      expect(before?.delivered).toEqual([]);
      if (!interrupted) expect(before?.turn_news).toBeNull();
      expect(before?.queue.map((entry) => entry.task)).toEqual([
        "card2",
        "card3",
      ]);
      expect(before?.queue_break !== null).toBe(script.includes("deleted"));
      await hostResume({ run: "garden" }, project.root);
      expect((await project.wait()).questions[0]?.text).toBe(
        "Inspect corrected chain results?",
      );
      const retried = JSON.parse(
        await readFile(join(directory(), "corrections-retried"), "utf8"),
      );
      expect(retried.queue).toEqual(before?.queue.map((entry) => entry.id));
      for (const key of seen.news.agents)
        expect(retried.news.agents).toContain(key);
      expect(retried.delivered).toEqual([]);
      const prompts = await project.prompts();
      expect(prompts).toHaveLength(5);
      for (const key of seen.news.agents)
        expect(prompts[3]?.prompt).toContain(`Agent ${key} exited:`);
      if (script.includes("deleted"))
        expect(prompts[3]?.prompt).toContain("Tasks not started: card2, card3");
      expect(await starts()).toEqual(
        script.includes("deleted")
          ? ["1", "1", "2", "3"]
          : ["1", "2", "3", "1", "2", "3"],
      );
      const attempts = (await readEvents(project.root, "garden"))
        .filter((event) => event.type === "agent.dispatched")
        .map((event) => `${event.agent}#${event.attempt}`);
      expect(attempts).toHaveLength(script.includes("deleted") ? 4 : 6);
      expect(new Set(attempts).size).toBe(attempts.length);
      expect((await readHost(project.root, "garden"))?.delivered).toEqual(
        expect.arrayContaining(attempts),
      );
    },
  );

  it("queues corrections in the resumed turn receiving the break again", async () => {
    await gated();
    await release(1, 2, 3);
    await project.start("queue-deleted-corrections-resume");
    expect((await project.wait()).reason).toBe("turn-failed");
    expect((await readHost(project.root, "garden"))?.delivered).toEqual([]);
    await hostResume({ run: "garden" }, project.root);
    expect((await project.wait()).questions[0]?.text).toBe(
      "Inspect corrected chain results?",
    );
    const seen = JSON.parse(
      await readFile(join(directory(), "corrections-started"), "utf8"),
    );
    expect(seen).toMatchObject({
      turn: 4,
      delivered: [],
      news: { turn: 4, queue_break: { tasks: ["card2", "card3"] } },
    });
    expect(await starts()).toEqual(["1", "1", "2", "3"]);
    expect((await project.prompts())[3]?.prompt).toContain(
      "The run was interrupted",
    );
  });

  it("queues corrections in the first fresh session's turn receiving the results", async () => {
    await gated();
    await project.start("queue-fresh-corrections", "light");
    await ready("waiting-user");
    await project.signOff();
    await release(1, 2, 3);
    expect((await project.wait()).questions[0]?.text).toBe(
      "Inspect corrected chain results?",
    );
    expect(await starts()).toEqual(["1", "2", "3", "1", "2", "3"]);
    const prompts = await project.prompts();
    expect(prompts.map((entry) => entry.resumed)).toEqual([
      false,
      true,
      false,
      true,
    ]);
    expect(prompts[2]?.prompt.match(/Agent agent-/g)).toHaveLength(3);
    expect(prompts[2]?.prompt).toContain(".fenrir/runs/garden/plan.md");
    expect(
      (await readEvents(project.root, "garden")).filter(
        (event) => event.type === "host.turn_started" && event.fresh,
      ),
    ).toMatchObject([{ turn: 3 }]);
  });

  it("drops a claimed launch's large prompt from run, host snapshots and status", async () => {
    await gated();
    await project.start("queue");
    await ready();
    const marker = "large-private-launch-content";
    await writeFile(
      join(directory(), "card2.md"),
      `[chain-card:2]\n${marker.repeat(40_000)}`,
    );
    await release(1);
    await until(async () => (await starts()).includes("2"));
    const check = async () => {
      const record = await readFile(join(directory(), "run.json"), "utf8");
      const host = await readFile(join(directory(), "host.json"), "utf8");
      const view = await status({ run: "garden", json: true }, project.root);
      for (const value of [record, host, view]) {
        expect(value).not.toContain(marker);
        expect(value).not.toContain("pending_dispatch");
      }
      expect(view).not.toContain("queue_id");
      expect(host).not.toContain("queue_id");
    };
    await check();
    await release(2);
    await until(async () => (await starts()).includes("3"));
    expect(
      (await readHost(project.root, "garden"))?.chain_results.some(
        (agent) => agent.task === "card2",
      ),
    ).toBe(true);
    await check();
    await release(3);
    await project.wait();
    await check();
  });

  it.each(["failed", "blocked", "missing", "deleted"])(
    "breaks the chain on %s, naming the reason and unstarted cards",
    async (mode) => {
      await gated();
      await release(1, 2, 3);
      await project.start(`queue-${mode}`);
      expect((await project.wait()).state).toBe("waiting-user");
      const prompts = await project.prompts();
      expect(prompts).toHaveLength(3);
      const news = prompts[2]?.prompt ?? "";
      expect(news).toContain("The card chain broke:");
      expect(news).toContain(
        mode === "deleted"
          ? "Could not start task card2"
          : mode === "failed"
            ? "Task card2 failed"
            : "did not report STATUS: done",
      );
      expect(news).toContain(
        mode === "deleted"
          ? "Tasks not started: card2, card3"
          : "Tasks not started: card3",
      );
      expect(news.match(/Agent agent-/g)).toHaveLength(
        mode === "deleted" ? 1 : 2,
      );
      expect(await starts()).toEqual(mode === "deleted" ? ["1"] : ["1", "2"]);
      expect((await readHost(project.root, "garden"))?.queue).toEqual([]);
    },
  );

  it.each([false, true])(
    "continues the chain before waking after its supervisor is killed or blocked without an interrupted turn: %s",
    async (blocked) => {
      await gated();
      await release(1);
      await project.start("queue");
      await until(async () =>
        (await run()).agents.some(
          (agent) =>
            agent.task === "card2" &&
            typeof agent.monitor_pid === "number" &&
            typeof agent.pid === "number",
        ),
      );
      await withDispatchLock(project.root, async () => {});
      const beat = join(directory(), "host.beat");
      const pid = Number(await readFile(beat, "utf8"));
      process.kill(pid, "SIGKILL");
      await until(async () => !processExists(pid));
      await utimes(beat, 0, 0);
      if (blocked) {
        const { recoverSupervisorLocks } = await import("../src/run/store.js");
        await recoverSupervisorLocks(project.root, pid);
        await withRunLock(project.root, async () => {
          const host = await readHost(project.root, "garden");
          if (!host) throw new Error("Missing host.");
          host.state = "blocked";
          host.reason = "error";
          host.supervisor = null;
          await writeHost(project.root, host);
        });
      }
      await hostResume({ run: "garden" }, project.root);
      await release(2, 3);
      expect((await project.wait()).state).toBe("waiting-user");
      expect(await starts()).toEqual(["1", "2", "3"]);
      expect(await project.prompts()).toHaveLength(3);
      expect(
        (await project.prompts())[2]?.prompt.match(/Agent agent-/g),
      ).toHaveLength(3);
      expect(
        (await readEvents(project.root, "garden")).filter(
          (event) => event.type === "agent.dispatched",
        ),
      ).toHaveLength(3);
    },
  );

  it("clears the queue on stop and starts no successor", async () => {
    await gated();
    await project.start("queue");
    await ready();
    await hostStop({ run: "garden", reason: "cancelled" }, project.root);
    await release(1, 2, 3);
    await until(async () =>
      (await run()).agents.every((agent) => agent.status !== "running"),
    );
    expect(await starts()).toEqual(["1"]);
    expect((await readHost(project.root, "garden"))?.queue).toEqual([]);
  });

  it.each([
    { disconnected: false, claimed: false },
    { disconnected: true, claimed: false },
    { disconnected: true, claimed: true },
  ])(
    "recovers a committed queued launch (disconnected: $disconnected, claimed before resume: $claimed)",
    async ({ disconnected, claimed }) => {
      const recordedHome = join(project.root, "recorded-home");
      const homes = join(project.root, "homes.yaml");
      const homeLog = join(project.root, "home-log.jsonl");
      await mkdir(recordedHome);
      await writeFile(homes, "invalid: [");
      vi.stubEnv("FENRIR_HOMES_FILE", homes);
      await gated();
      project.launchArgs.push(`--fake-home-log=${homeLog}`);
      await project.configure();
      await project.start("queue");
      await ready();
      // The supervisor may still be delivering card1 to its monitor when the
      // queue becomes visible. Killing it then can prevent card1 from starting,
      // making the later wait for success impossible. This test interrupts the
      // card2 commit boundary; first make card1's independent ownership certain.
      await until(async () =>
        (await run()).agents.some(
          (agent) =>
            agent.task === "card1" &&
            typeof agent.monitor_pid === "number" &&
            typeof agent.pid === "number",
        ),
      );
      const beat = join(directory(), "host.beat");
      const pid = Number(await readFile(beat, "utf8"));
      process.kill(pid, "SIGKILL");
      await until(async () => !processExists(pid));
      // host resume reclaims only locks owned by the killed supervisor.
      const { recoverSupervisorLocks } = await import("../src/run/store.js");
      await recoverSupervisorLocks(project.root, pid);
      await release(1);
      await until(async () => (await run()).agents[0]?.status === "succeeded");
      const config = await loadConfig(project.root);
      let launch: WorkerTask | undefined;
      await withRunLock(project.root, async () => {
        const host = await readHost(project.root, "garden");
        const record = await run();
        const previous = record.agents[0];
        const card = host?.queue[0];
        if (!host || !previous || !card)
          throw new Error("Missing queued launch.");
        previous.reported_at = new Date().toISOString();
        const agent: AgentRecord = {
          ...previous,
          name: "agent-recovered",
          home: "recorded",
          home_path: recordedHome,
          task: card.task,
          pid: null,
          monitor_pid: null,
          session_id: null,
          status: "running",
          exit_code: null,
          ended_at: null,
          reported_at: null,
          started_at: new Date().toISOString(),
          queue_id: card.id,
          log: join(directory(), "logs/recovered.log"),
          final_message_file: join(directory(), "messages/recovered.txt"),
        };
        const invocation = getAdapter("codex", config).buildInvocation(
          "[chain-card:2]",
          {
            launchArgs: project.launchArgs,
            outputFile: agent.final_message_file,
          },
        );
        agent.pending_dispatch = {
          command: invocation.argv,
          stdin: invocation.stdin,
          branch: card.branch,
          resumed: false,
          new_session: "requested",
          sent: {
            file: "recovered.sent.txt",
            excerpt: "card2",
            chars: 5,
            start: 0,
            end: 5,
          },
        };
        launch = {
          root: project.root,
          run: "garden",
          agent,
          command: invocation.argv,
          stdin: invocation.stdin,
        };
        await writeFile(
          join(directory(), "messages/recovered.sent.txt"),
          invocation.stdin,
        );
        record.agents.push(agent);
        await writeRun(project.root, record);
        // This is the crash boundary: run.json is committed; host.json still has card2.
      });
      await utimes(beat, 0, 0);
      if (!launch) throw new Error("Missing launch data.");
      const task = launch;
      const pending = task.agent.pending_dispatch;
      if (!pending) throw new Error("Missing launch journal.");
      const dispatched = {
        source: "cli" as const,
        type: "agent.dispatched" as const,
        agent: task.agent.name,
        attempt: task.agent.attempt ?? 1,
        role: task.agent.role,
        kind: task.agent.kind,
        branch: pending.branch,
        task: task.agent.task ?? null,
        resumed: pending.resumed,
        new_session: pending.new_session,
        sent: pending.sent,
        ...(task.agent.home ? { home: task.agent.home } : {}),
        ...(task.agent.model ? { model: task.agent.model } : {}),
        ...(task.agent.effort ? { effort: task.agent.effort } : {}),
      };
      const dispatches = async () =>
        (await readEvents(project.root, "garden")).filter(
          (event) =>
            event.type === "agent.dispatched" &&
            event.agent === task.agent.name,
        );
      // Journal-only recovery must write the event; a live monitor can only
      // exist after its supervisor has already written it.
      expect(await dispatches()).toHaveLength(0);
      if (disconnected) {
        // A supervisor consumes the queue entry before publishing the event
        // and starting the monitor. Only journal-only recovery repairs it.
        await withRunLock(project.root, async () => {
          const host = await readHost(project.root, "garden");
          if (!host || host.queue[0]?.id !== task.agent.queue_id)
            throw new Error("Missing committed queue entry.");
          host.queue.shift();
          host.chain = task.agent.task ?? null;
          await writeHost(project.root, host);
        });
        await appendEvent(project.root, "garden", dispatched);
        const monitor = fork(
          new URL("../src/run/worker.ts", import.meta.url),
          [],
          {
            cwd: project.root,
            execArgv: ["--import", import.meta.resolve("tsx")],
            stdio: ["ignore", "ignore", "ignore", "ipc"],
            windowsHide: true,
          },
        );
        await new Promise<void>((resolve, reject) => {
          monitor.once("error", reject);
          monitor.send(task, (error) => {
            if (error) reject(error);
            else {
              if (!claimed && monitor.connected) monitor.disconnect();
              resolve();
            }
          });
        });
        monitor.unref();
        if (claimed) {
          // Keep card2 gated and observe durable ownership before hostResume.
          await until(async () =>
            (await run()).agents.some(
              (agent) =>
                agent.name === task.agent.name &&
                agent.monitor_pid === monitor.pid,
            ),
          );
          const current = (await run()).agents.find(
            (agent) => agent.name === task.agent.name,
          );
          expect(current).toMatchObject({
            status: "running",
            monitor_pid: monitor.pid,
          });
          expect(current).not.toHaveProperty("pending_dispatch");
          if (monitor.connected) monitor.disconnect();
        }
        // Without the ownership wait, disconnect may precede task delivery.
        // Recovery must replay the launch or retain its existing monitor.
      }
      await hostResume({ run: "garden" }, project.root);
      await release(2, 3);
      expect((await project.wait()).state).toBe("waiting-user");
      expect(await starts()).toEqual(["1", "2", "3"]);
      expect((await run()).agents).toHaveLength(3);
      expect(
        (await run()).agents.find((agent) => agent.name === "agent-recovered"),
      ).toMatchObject({ home: "recorded", home_path: recordedHome });
      const received = (await readFile(homeLog, "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      expect(received.find((entry) => entry.card === "2").home).toBe(
        recordedHome,
      );
      expect(
        await readFile(join(directory(), "host.json"), "utf8"),
      ).not.toContain("home_path");
      const events = await dispatches();
      expect(events).toHaveLength(1);
      expect(events).toMatchObject([
        {
          ...dispatched,
          home: "recorded",
          resumed: false,
          new_session: "requested",
        },
      ]);
      expect(
        (await project.prompts())[2]?.prompt.match(/Agent agent-/g),
      ).toHaveLength(3);
    },
  );

  it("keeps the break reason and unstarted tasks until a successful host turn", async () => {
    await gated();
    await release(1, 2, 3);
    await project.start("queue-blocked-retry");
    expect((await project.wait()).reason).toBe("turn-failed");
    expect((await readHost(project.root, "garden"))?.queue_break).toMatchObject(
      { reason: expect.stringContaining("card2"), tasks: ["card3"] },
    );
    await hostResume({ run: "garden" }, project.root);
    expect((await project.wait()).state).toBe("waiting-user");
    const prompt = (await project.prompts()).at(-1)?.prompt;
    expect(prompt).toContain("Tasks not started: card3");
    expect(prompt?.match(/Agent agent-/g)).toHaveLength(2);
    expect(await starts()).toEqual(["1", "2"]);
  });

  it.each([false, true])(
    "queues a resume with its recorded home (present: %s) and attaches the current diff at launch",
    async (hasHome) => {
      const recordedHome = join(project.root, "recorded-home");
      const changedHome = join(project.root, "changed-home");
      const homes = join(project.root, "homes.yaml");
      await mkdir(recordedHome);
      await mkdir(changedHome);
      await writeFile(homes, stringify({ codex: { changed: changedHome } }));
      vi.stubEnv("FENRIR_HOMES_FILE", homes);
      vi.stubEnv("CODEX_HOME", "inherited-home");
      await gated();
      await project.start("queue");
      await ready();
      await withRunLock(project.root, async () => {
        const record = await run();
        const previous = record.agents[0];
        const host = await readHost(project.root, "garden");
        if (!previous || !host) throw new Error("Missing host.");
        record.agents.push({
          ...previous,
          name: "agent-old",
          ...(hasHome ? { home: "recorded", home_path: recordedHome } : {}),
          task: "old",
          status: "succeeded",
          session_id: "fake-session",
          pid: null,
          monitor_pid: null,
        });
        const older = record.agents.at(-1);
        if (!hasHome && older) delete older.provider;
        host.delivered.push("agent-old#1");
        await appendEvent(project.root, "garden", {
          source: "host",
          type: "task.added",
          task: "old",
          title: "Earlier work",
          owner: "worker",
          after: [],
        });
        await writeRun(project.root, record);
        await writeHost(project.root, host);
      });
      const options = {
        run: "garden",
        role: "worker",
        branch: "feat/chain",
        promptFile: "requirement.txt",
        resume: "agent-old",
        after: "card3",
        attachDiff: "HEAD",
      };
      project.roleHome = "changed";
      if (!hasHome) project.launchArgs.push("-cmodel_provider=present");
      await project.configure();
      expect(await dispatch(options, project.root)).toBe(
        "Queued old after card3.",
      );
      await expect(dispatch(options, project.root)).rejects.toThrow("already");
      await release(1, 2, 3);
      expect((await project.wait()).state).toBe("waiting-user");
      const resumed = (await run()).agents.find(
        (agent) => agent.name === "agent-old",
      );
      expect(resumed).toMatchObject({
        task: "old",
        attempt: 2,
        status: "succeeded",
      });
      if (hasHome)
        expect(resumed).toMatchObject({
          home: "recorded",
          home_path: recordedHome,
        });
      else expect(resumed).not.toHaveProperty("home_path");
      const receipt = JSON.parse(
        await readFile(
          join(project.root, ".worktree/feat/chain/receipt.json"),
          "utf8",
        ),
      );
      expect(receipt.home).toBe(hasHome ? recordedHome : "inherited-home");
      expect(
        (await project.prompts())[2]?.prompt.match(/Agent agent-/g),
      ).toHaveLength(4);
      const event = (await readEvents(project.root, "garden")).find(
        (event) =>
          event.type === "agent.dispatched" && event.agent === "agent-old",
      );
      expect(event).toMatchObject({ resumed: true, task: "old" });
    },
  );

  it("validates a queued dispatch immediately and refuses duplicate or non-tail links", async () => {
    await gated();
    await project.start("queue");
    await ready();
    const options = {
      run: "garden",
      role: "worker",
      branch: "feat/chain",
      promptFile: "requirement.txt",
      task: "card3",
      after: "card1",
    };
    await expect(dispatch(options, project.root)).rejects.toThrow("already");
    const { task: _task, ...withoutTask } = options;
    await expect(dispatch(withoutTask, project.root)).rejects.toThrow(
      "--task is required",
    );
    const running = (await run()).agents[0];
    if (!running) throw new Error("The first card did not start.");
    await expect(
      dispatch({ ...withoutTask, resume: running.name }, project.root),
    ).rejects.toThrow("still running");
    await expect(
      dispatch({ ...options, task: "unknown" }, project.root),
    ).rejects.toThrow("Unknown task");
    await expect(
      dispatch({ ...options, task: "card1" }, project.root),
    ).rejects.toThrow("already");
    await expect(
      dispatch(
        { ...options, task: "card3", promptFile: "absent.md" },
        project.root,
      ),
    ).rejects.toThrow("ENOENT");
    await expect(
      dispatch({ ...options, attachDiff: "missing-base" }, project.root),
    ).rejects.toThrow();
    await expect(
      dispatch({ ...options, role: "unknown" }, project.root),
    ).rejects.toThrow("Unknown role");
    await expect(
      dispatch({ ...options, run: "unmanaged" }, project.root),
    ).rejects.toThrow("Dispatch after the previous agent has exited");
    await release(1, 2, 3);
    await project.wait();
  });
});
