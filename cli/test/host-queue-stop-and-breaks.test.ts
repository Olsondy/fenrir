import { describe, expect, it } from "vitest";
import { hostResume, hostStop } from "../src/commands/host.js";
import { readHost } from "../src/host/state.js";
import { setupHostQueue } from "./helpers/host-queue.js";
import { longTestTimeoutMs } from "./helpers/timing.js";

describe("a managed queue of cards", { timeout: longTestTimeoutMs }, () => {
  const { project, starts, run, gated, release, until, ready } =
    setupHostQueue();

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
});
