import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { dispatch } from "../src/commands/dispatch.js";
import { hostAnswer } from "../src/commands/host.js";
import { eventsFile } from "../src/events/log.js";
import { openHosts, readHost } from "../src/host/state.js";
import { setupHostProject } from "./helpers/host-project.js";
import { holdWorktrees } from "./helpers/slow-worktree.js";

describe("a managed host, from start to close", () => {
  const project = setupHostProject();
  it("runs two hosts independently and closes both by the usual rules", async () => {
    project.maxOpen = 2;
    await project.configure();
    await Promise.all([project.start("work"), project.startOther("orchard")]);
    expect(await openHosts(project.root)).toEqual(["garden", "orchard"]);
    await expect(project.startOther("third")).rejects.toThrow(
      "Open hosts: garden, orchard. The host.max_open limit is 2",
    );
    expect((await project.waitOther("orchard")).state).toBe("waiting-user");
    const other = await readFile(
      join(project.root, ".fenrir/runs/orchard/host.json"),
    );
    const otherEvents = await readFile(eventsFile(project.root, "orchard"));
    await project.signOff();
    expect((await project.wait()).questions[0]?.text).toBe("Merge feat/task?");
    expect(
      await readFile(join(project.root, ".fenrir/runs/orchard/host.json")),
    ).toEqual(other);
    expect(await readFile(eventsFile(project.root, "orchard"))).toEqual(
      otherEvents,
    );
    await project.answer();
    const firstClosed = project.wait();
    await hostAnswer(
      { run: "orchard", task: "signoff", file: "answer.txt" },
      project.root,
    );
    const orchardQuestion = project.waitOther("orchard");
    expect((await firstClosed).state).toBe("closed");
    expect((await orchardQuestion).questions[0]?.text).toBe(
      "Merge feat/orchard?",
    );
    await hostAnswer(
      { run: "orchard", task: "merge", file: "answer.txt" },
      project.root,
    );
    expect((await project.waitOther("orchard")).state).toBe("closed");
    expect(await openHosts(project.root)).toEqual([]);
  });

  it("admits exactly one of two concurrent starts into the last slot", async () => {
    project.maxOpen = 2;
    await project.configure();
    await project.start("repeat");
    const held = await holdWorktrees(project.root, "orchard");
    try {
      const first = project.startOther("orchard");
      await held.orchard.started();
      const second = expect(project.startOther("third")).rejects.toThrow(
        "garden, orchard",
      );
      await held.orchard.release();
      await first;
      await second;
      expect(await readHost(project.root, "third")).toBeNull();
    } finally {
      await held.orchard.release();
    }
  });

  it("reserves an open host's branch for its own run", async () => {
    project.maxOpen = 2;
    await project.configure();
    await project.start("repeat");
    await expect(project.startOther("orchard", "feat/task")).rejects.toThrow(
      'Run "garden" has an open host',
    );
    await expect(
      dispatch(
        {
          run: "orchard",
          branch: "feat/task",
          role: "worker",
          promptFile: "requirement.txt",
        },
        project.root,
      ),
    ).rejects.toThrow('Run "garden" has an open host');
    expect(
      await dispatch(
        {
          run: "garden",
          branch: "feat/task",
          role: "worker",
          promptFile: "requirement.txt",
        },
        project.root,
      ),
    ).toContain("agent-");
  });

  it("starts no host in a worktree where another run's agent works", async () => {
    project.launchArgs = [`--fake-gate=${join(project.root, "release")}`];
    await project.configure();
    const held = await holdWorktrees(project.root, "task");
    try {
      const agent = dispatch(
        {
          run: "orchard",
          branch: "feat/task",
          role: "worker",
          promptFile: "requirement.txt",
        },
        project.root,
      );
      await held.task.started();
      const refused = expect(project.start("repeat")).rejects.toThrow(
        "An agent is already running",
      );
      await held.task.release();
      await agent;
      await refused;
      expect(await readHost(project.root, "garden")).toBeNull();
    } finally {
      await held.task.release();
      await writeFile(join(project.root, "release"), "");
    }
  });
});
