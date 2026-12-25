import { fork } from "node:child_process";
import { mkdir, readFile, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { stringify } from "yaml";
import { getAdapter } from "../src/adapters/index.js";
import { dispatch } from "../src/commands/dispatch.js";
import { hostResume } from "../src/commands/host.js";
import { loadConfig } from "../src/config/index.js";
import { appendEvent, readEvents } from "../src/events/log.js";
import { readHost, writeHost } from "../src/host/state.js";
import { processExists } from "../src/run/process.js";
import { type AgentRecord, withRunLock, writeRun } from "../src/run/store.js";
import type { WorkerTask } from "../src/run/worker.js";
import { setupHostQueue } from "./helpers/host-queue.js";
import { longTestTimeoutMs } from "./helpers/timing.js";

describe("a managed queue of cards", { timeout: longTestTimeoutMs }, () => {
  const { project, directory, starts, run, gated, release, until, ready } =
    setupHostQueue();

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
});
