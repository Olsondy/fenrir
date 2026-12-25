import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { readEvents } from "../../src/events/log.js";
import { readHost } from "../../src/host/state.js";
import { readRunOrEmpty } from "../../src/run/store.js";
import { setupHostProject } from "./host-project.js";
import { longTestTimeoutMs, within } from "./timing.js";

export function setupHostQueue() {
  const project = setupHostProject(longTestTimeoutMs);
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
    const deadline = Date.now() + within(0.6, longTestTimeoutMs);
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
  return {
    project,
    directory,
    starts,
    run,
    gated,
    release,
    until,
    ready,
    firstCardSettled,
  };
}
