import { readFile, utimes, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { describe, expect, it } from "vitest";
import { dispatch } from "../src/commands/dispatch.js";
import { hostResume } from "../src/commands/host.js";
import { status } from "../src/commands/status.js";
import { readEvents } from "../src/events/log.js";
import { readHost, writeHost } from "../src/host/state.js";
import { processExists } from "../src/run/process.js";
import { withDispatchLock, withRunLock } from "../src/run/store.js";
import { setupHostQueue } from "./helpers/host-queue.js";
import { longTestTimeoutMs } from "./helpers/timing.js";

describe("a managed queue of cards", { timeout: longTestTimeoutMs }, () => {
  const { project, directory, starts, run, gated, release, until, ready } =
    setupHostQueue();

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
