import { mkdir, rmdir } from "node:fs/promises";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { boardRecordPath, findBoard } from "../src/board/identity.js";
import { BoardIdle } from "../src/board/idle.js";
import { board } from "../src/commands/board.js";
import { hostResume } from "../src/commands/host.js";
import { status } from "../src/commands/status.js";
import { readHost, updateHost } from "../src/host/state.js";
import { Supervisor, type SupervisorTask } from "../src/host/supervisor.js";
import { projectPaths } from "../src/run/store.js";
import { setupHostProject } from "./helpers/host-project.js";
import { within } from "./helpers/timing.js";

const opener = vi.hoisted(() => vi.fn(async (_url: string) => {}));

// The supervisor works in this process, so that a test sees what it opens.
vi.mock("../src/run/detached.js", async (original) => {
  const actual = await original<typeof import("../src/run/detached.js")>();
  return {
    ...actual,
    startDetached: async (
      ...args: Parameters<typeof actual.startDetached>
    ): Promise<void> => {
      if (args[2].label !== "Host supervisor")
        return actual.startDetached(...args);
      void new Supervisor(args[1] as SupervisorTask, {
        opener,
        reconnectMs: within(0.005),
      }).supervise();
    },
  };
});

describe("the board of a managed run", () => {
  const project = setupHostProject();
  const running = async () =>
    findBoard(project.root, (await projectPaths(project.root)).commonDir);
  const later = (run: string) =>
    `The board starts with the run's first task. fenrir status --run ${run} then shows its address.`;
  beforeEach(() => {
    opener.mockReset();
    vi.stubEnv("FENRIR_BOARD_AUTO_START", "1");
    vi.stubEnv("CI", "");
    vi.stubEnv("SSH_CONNECTION", undefined);
    vi.stubEnv("SSH_TTY", undefined);
    vi.stubEnv("DISPLAY", ":1");
  });

  it("starts and opens the board with the first task, which the page shows, and reuses it", async () => {
    project.maxOpen = 2;
    await project.configure();
    const shown: string[] = [];
    opener.mockImplementation(async (url) => {
      const run = await fetch(new URL("/api/runs/garden", url));
      const { tasks } = (await run.json()) as { tasks: { id: string }[] };
      shown.push(...tasks.map((task) => task.id));
    });
    try {
      expect(await project.start("repeat")).toContain(`\n${later("garden")}`);
      expect(await running()).toBeNull();
      expect(opener).not.toHaveBeenCalled();
      const event = await project.wait();
      const found = await running();
      const line = `Board: ${found?.url}#run=garden`;
      expect(event).toMatchObject({ state: "waiting-user", board: line });
      expect(opener).toHaveBeenCalledExactlyOnceWith(
        `${found?.url}#run=garden`,
      );
      expect(shown).toEqual(["merge"]);
      expect(await status({ run: "garden" }, project.root)).toContain(
        `\n${line}\n`,
      );

      expect(await project.startOther("orchard")).toContain(
        `\nBoard: ${found?.url}#run=orchard`,
      );
      expect((await project.waitOther("orchard")).board).toBe(
        `Board: ${found?.url}#run=orchard`,
      );
      expect((await running())?.id).toBe(found?.id);
      expect(opener).toHaveBeenCalledTimes(1);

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

  it("starts one board and one page for two runs with their first task at the same time", async () => {
    project.maxOpen = 2;
    await project.configure();
    vi.stubEnv("FENRIR_FAKE_HOST", "repeat");
    try {
      await Promise.all([
        project.startOther("garden"),
        project.startOther("orchard"),
      ]);
      const events = await Promise.all([
        project.waitOther("garden"),
        project.waitOther("orchard"),
      ]);
      const found = await running();
      expect(events.map((event) => event.board)).toEqual([
        `Board: ${found?.url}#run=garden`,
        `Board: ${found?.url}#run=orchard`,
      ]);
      expect(opener).toHaveBeenCalledTimes(1);
    } finally {
      await board({ stop: true }, project.root);
    }
  });

  it("starts and opens nothing for a run that ends without a task", async () => {
    await project.start("no-git");
    expect(await project.wait()).toMatchObject({
      state: "blocked",
      board: null,
    });
    expect(await running()).toBeNull();
    expect(opener).not.toHaveBeenCalled();
  });

  it("does not bring back a board the user stopped when the user answers", async () => {
    await project.start("repeat");
    await project.wait();
    await board({ stop: true }, project.root);
    await project.answer();
    await project.wait();
    expect(await running()).toBeNull();
    expect(opener).toHaveBeenCalledTimes(1);
  });

  it("keeps the run going and the reason when the board cannot start, and tries again at resume", async () => {
    const record = boardRecordPath(
      (await projectPaths(project.root)).commonDir,
    );
    await mkdir(record);
    expect(await project.start("repeat")).toContain(later("garden"));
    const event = await project.wait();
    expect(event.state).toBe("waiting-user");
    expect(event.board).toMatch(/^The board did not start: /);
    expect(opener).not.toHaveBeenCalled();
    await rmdir(record);
    await updateHost(project.root, "garden", (host) => {
      host.state = "blocked";
      host.supervisor = null;
    });
    try {
      expect(await hostResume({ run: "garden" }, project.root)).toContain(
        "\nThe board starts now.",
      );
      await vi.waitFor(
        async () =>
          expect((await readHost(project.root, "garden"))?.board).toMatch(
            /^Board: /,
          ),
        { timeout: within(0.5), interval: within(0.001) },
      );
      expect(opener).toHaveBeenCalledTimes(1);
    } finally {
      await board({ stop: true }, project.root);
    }
  });
});
