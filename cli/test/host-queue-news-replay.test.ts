import { readFile, utimes } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { dispatch } from "../src/commands/dispatch.js";
import { hostResume } from "../src/commands/host.js";
import { readEvents } from "../src/events/log.js";
import { beat, readHost, writeHost } from "../src/host/state.js";
import { processExists } from "../src/run/process.js";
import { withRunLock } from "../src/run/store.js";
import { setupHostQueue } from "./helpers/host-queue.js";
import { longTestTimeoutMs } from "./helpers/timing.js";

describe("a managed queue of cards", { timeout: longTestTimeoutMs }, () => {
  const { project, directory, starts, run, gated, release, until } =
    setupHostQueue();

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
});
