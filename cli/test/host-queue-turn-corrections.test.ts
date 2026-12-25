import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { hostResume } from "../src/commands/host.js";
import { readEvents } from "../src/events/log.js";
import { readHost } from "../src/host/state.js";
import { setupHostQueue } from "./helpers/host-queue.js";
import { longTestTimeoutMs } from "./helpers/timing.js";

describe("a managed queue of cards", { timeout: longTestTimeoutMs }, () => {
  const { project, directory, starts, run, gated, release, ready } =
    setupHostQueue();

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
    await project.start("queue-fresh-corrections", "lite");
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
});
