import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { boardRecordPath, findBoard } from "../src/board/identity.js";
import { BoardIdle } from "../src/board/idle.js";
import { board } from "../src/commands/board.js";
import { dispatch } from "../src/commands/dispatch.js";
import { hostAnswer, hostResume, hostStart } from "../src/commands/host.js";
import { eventsFile } from "../src/events/log.js";
import { openHosts, readHost, updateHost } from "../src/host/state.js";
import { projectPaths } from "../src/run/store.js";
import { cli } from "./helpers/cli.js";
import { setupHostProject } from "./helpers/host-project.js";
import { holdWorktrees } from "./helpers/slow-worktree.js";
import { within } from "./helpers/timing.js";

describe("a managed host, from start to close", () => {
  const project = setupHostProject();

  const enableBoard = () => {
    vi.stubEnv("FENRIR_BOARD_AUTO_START", "1");
    vi.stubEnv("CI", "");
    vi.stubEnv("SSH_CONNECTION", undefined);
    vi.stubEnv("SSH_TTY", undefined);
    vi.stubEnv("DISPLAY", ":1");
  };

  it("starts a board after the supervisor, reuses it for another host, and keeps open hosts alive", async () => {
    enableBoard();
    project.maxOpen = 2;
    await project.configure();
    vi.stubEnv("FENRIR_FAKE_HOST", "repeat");
    const opener = vi.fn(async (_url: string) => {});
    try {
      const start = await hostStart(
        { run: "garden", branch: "feat/task", promptFile: "requirement.txt" },
        project.root,
        opener,
      );
      const paths = await projectPaths(project.root);
      const running = await findBoard(project.root, paths.commonDir);
      expect(start).toContain(`\nBoard: ${running?.url}#run=garden`);
      expect(opener).toHaveBeenCalledExactlyOnceWith(
        `${running?.url}#run=garden`,
      );
      const next = await hostStart(
        {
          run: "orchard",
          branch: "feat/orchard",
          promptFile: "requirement.txt",
        },
        project.root,
        opener,
      );
      expect(next).toContain(`\nBoard: ${running?.url}#run=orchard`);
      expect(opener).toHaveBeenCalledTimes(1);
      expect((await findBoard(project.root, paths.commonDir))?.id).toBe(
        running?.id,
      );
      await project.wait();
      await project.waitOther("orchard");
      const duration = within(0.01);
      const idle = new BoardIdle(project.root, duration);
      for (const state of ["running", "waiting-user", "blocked"] as const) {
        await updateHost(project.root, "garden", (host) => {
          host.state = state;
        });
        expect(await idle.expired(0, 0)).toBe(false);
        expect(await idle.expired(0, duration * 4)).toBe(false);
      }
      await updateHost(project.root, "garden", (host) => {
        host.state = "closed";
      });
      await updateHost(project.root, "orchard", (host) => {
        host.state = "stopped";
      });
      expect(await idle.expired(0, duration * 5)).toBe(false);
      expect(await idle.expired(0, duration * 6)).toBe(true);
    } finally {
      await board({ stop: true }, project.root);
    }
  });

  it("leaves the host successful when the board cannot start, and resumes with an injectable opener", async () => {
    enableBoard();
    vi.stubEnv("FENRIR_FAKE_HOST", "repeat");
    const paths = await projectPaths(project.root);
    const record = boardRecordPath(paths.commonDir);
    await mkdir(record);
    const opener = vi.fn(async (_url: string) => {});
    const result = await hostStart(
      { run: "garden", branch: "feat/task", promptFile: "requirement.txt" },
      project.root,
      opener,
    );
    expect(result).toMatch(/^Started the host.*\nThe board did not start: /);
    expect(opener).not.toHaveBeenCalled();
    expect((await project.wait()).state).toBe("waiting-user");
    await updateHost(project.root, "garden", (host) => {
      host.state = "blocked";
      host.supervisor = null;
    });
    const { rmdir } = await import("node:fs/promises");
    await rmdir(record);
    try {
      expect(await hostResume({ run: "garden" }, project.root, opener)).toMatch(
        /^Resumed the host of run garden\.\nBoard: /,
      );
      expect(opener).toHaveBeenCalledTimes(1);
    } finally {
      await board({ stop: true }, project.root);
    }
  });

  it.each([
    ["lite", "lite"],
    ["light", "lite"],
    ["full", "full"],
  ])(
    "records --level %s as %s in events and the brief",
    async (input, level) => {
      vi.stubEnv("FENRIR_FAKE_HOST", "repeat");
      const result = await cli(
        [
          "host",
          "start",
          "--run",
          "garden",
          "--branch",
          "feat/task",
          "--prompt-file",
          "requirement.txt",
          "--level",
          input,
        ],
        project.root,
      );
      expect(result).toMatchObject({ code: 0, stderr: "" });
      expect((await project.wait()).state).toBe("waiting-user");
      const log = await readFile(eventsFile(project.root, "garden"), "utf8");
      expect(JSON.parse(log.split("\n")[0] ?? "")).toMatchObject({
        type: "host.started",
        level,
      });
      const host = JSON.parse(
        await readFile(
          join(project.root, ".fenrir/runs/garden/host.json"),
          "utf8",
        ),
      );
      expect(host).not.toHaveProperty("level");
      expect((await project.prompts())[1]?.prompt).toContain(
        `- Level: ${level}`,
      );
    },
  );

  it("rejects an invalid level before writing state or creating a branch", async () => {
    const result = await cli(
      [
        "host",
        "start",
        "--run",
        "garden",
        "--branch",
        "feat/task",
        "--prompt-file",
        "requirement.txt",
        "--level",
        "quick",
      ],
      project.root,
    );
    expect(result.code).toBe(1);
    expect(result.stderr.trim()).toBe(
      'Invalid level "quick". Use lite or full.',
    );
    await expect(access(join(project.root, ".fenrir/runs"))).rejects.toThrow();
    await expect(access(join(project.root, ".worktree"))).rejects.toThrow();
    expect((await project.git("branch", "--list", "feat/task")).stdout).toBe(
      "",
    );
  });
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
