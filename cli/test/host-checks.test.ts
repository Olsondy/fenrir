import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import * as github from "../src/board/github.js";
import { hostCheck, hostResume, hostStop } from "../src/commands/host.js";
import { mark, taskBatch } from "../src/commands/task.js";
import { eventsFile } from "../src/events/log.js";
import { PROJECT_ENV, RUN_ENV } from "../src/run/select.js";
import { withRunLock } from "../src/run/store.js";
import { setupHostProject } from "./helpers/host-project.js";

describe("a managed host, from start to close", () => {
  const project = setupHostProject();
  it("resumes above a lowered limit and leaves the other host untouched on resume and stop", async () => {
    project.maxOpen = 2;
    await project.configure();
    await project.start("no-git");
    await project.wait();
    await project.startOther("orchard");
    await project.waitOther("orchard");
    const other = await readFile(
      join(project.root, ".fenrir/runs/orchard/host.json"),
    );
    const events = await readFile(eventsFile(project.root, "orchard"));
    project.maxOpen = 1;
    await project.configure();
    await expect(project.startOther("third")).rejects.toThrow(
      "Open hosts: garden, orchard.",
    );
    await hostResume({ run: "garden" }, project.root);
    await project.wait();
    await hostStop({ run: "garden", reason: "finished test" }, project.root);
    expect(
      await readFile(join(project.root, ".fenrir/runs/orchard/host.json")),
    ).toEqual(other);
    expect(await readFile(eventsFile(project.root, "orchard"))).toEqual(events);
  });

  it("checks the latest local base before front and single or batch merge marks", async () => {
    project.maxOpen = 2;
    await project.configure();
    await project.start("repeat");
    await project.wait();
    await project.git("commit", "--allow-empty", "-m", "test: advance base");
    const before = await readFile(eventsFile(project.root, "garden"));
    expect(await hostCheck({ run: "garden" }, project.root)).toMatchObject({
      code: 2,
      message: expect.stringContaining("1 commit behind"),
    });
    await expect(
      mark("merge", { run: "garden" }, project.root),
    ).rejects.toThrow("1 commit behind");
    await expect(
      taskBatch(
        { run: "garden" },
        project.root,
        Readable.from(["set absent done\nmark merge"]),
      ),
    ).rejects.toThrow(/Line 1:[\s\S]*Line 2:.*1 commit behind/);
    expect(await readFile(eventsFile(project.root, "garden"))).toEqual(before);
    await project.git(
      "-C",
      join(project.root, ".worktree/feat/task"),
      "merge",
      "main",
    );
    expect(await hostCheck({ run: "garden" }, project.root)).toMatchObject({
      code: 0,
      message: expect.stringContaining("feat/task"),
    });
    await mark("merge", { run: "garden" }, project.root);
    await taskBatch(
      { run: "garden" },
      project.root,
      Readable.from(["mark merge"]),
    );
    await writeFile(
      join(project.root, ".worktree/feat/task/dirty.txt"),
      "dirty",
    );
    await project.git(
      "-C",
      join(project.root, ".worktree/feat/task"),
      "add",
      "-f",
      "dirty.txt",
    );
    expect(await hostCheck({ run: "garden" }, project.root)).toMatchObject({
      code: 2,
      message: expect.stringContaining("uncommitted"),
    });
  });

  it("keeps legacy merge marks independent of the base and GitHub", async () => {
    await project.start("repeat");
    await project.wait();
    await expect(project.startOther("orchard")).rejects.toThrow(
      'Run "garden" still has an open host. One managed host runs per project: finish it, or fenrir host stop --run garden --reason <text>.',
    );
    const gh = vi.fn<github.GhRunner>(async () => {
      throw new Error("Legacy merge marks must not call gh.");
    });
    const runner = vi.spyOn(github, "runGh").mockReturnValue(gh);
    await project.git(
      "remote",
      "add",
      "origin",
      "https://github.com/acme/garden.git",
    );
    await project.git("branch", "-m", "main", "renamed-base");
    await mark("merge", { run: "garden" }, project.root);
    await taskBatch(
      { run: "garden" },
      project.root,
      Readable.from(["mark merge"]),
    );
    expect(runner).not.toHaveBeenCalled();
    expect(gh).not.toHaveBeenCalled();
  });

  it("prints the latest recorded title or null in host wait", async () => {
    await project.start("repeat");
    expect((await project.wait()).title).toBeNull();
    await mark("plan", { run: "garden", title: "First title" }, project.root);
    await mark("plan", { run: "garden", title: "Latest title" }, project.root);
    await mark("signoff", { run: "garden" }, project.root);
    expect((await project.wait()).title).toBe("Latest title");
  });

  it("checks GitHub facts without real gh and marks only a current or merged PR", async () => {
    project.maxOpen = 2;
    await project.configure();
    await project.start("repeat");
    await project.wait();
    await project.git(
      "remote",
      "add",
      "origin",
      "https://github.com/acme/garden.git",
    );
    const head = (await project.git("rev-parse", "feat/task")).stdout.trim();
    let count = "2\n";
    let prs = [
      {
        number: 7,
        state: "OPEN",
        url: "https://github.com/acme/garden/pull/7",
        headRefOid: head,
        baseRefName: "release/next",
        isCrossRepository: false,
        statusCheckRollup: [] as {
          name: string;
          status: string;
          conclusion: string;
        }[],
      },
    ];
    const gh = vi.fn<github.GhRunner>(async (args) => {
      if (args[0] === "pr") return JSON.stringify(prs);
      expect(args).toEqual([
        "api",
        `repos/{owner}/{repo}/compare/release%2Fnext...${prs[0]?.headRefOid}?per_page=1`,
        "--jq",
        ".behind_by",
      ]);
      return count;
    });
    vi.spyOn(github, "runGh").mockReturnValue(gh);
    const before = await readFile(eventsFile(project.root, "garden"));
    expect(
      (
        await withRunLock(project.root, () =>
          hostCheck({ run: "garden" }, project.root),
        )
      ).code,
    ).toBe(2);
    await expect(
      mark("merge", { run: "garden" }, project.root),
    ).rejects.toThrow("2 commits behind");
    await expect(
      taskBatch({ run: "garden" }, project.root, Readable.from(["mark merge"])),
    ).rejects.toThrow("Line 1: The branch is 2 commits behind");
    expect(await readFile(eventsFile(project.root, "garden"))).toEqual(before);
    count = "0";
    expect(await hostCheck({ run: "garden" }, project.root)).toMatchObject({
      code: 0,
      message: expect.stringContaining(
        `#7 (${prs[0]?.url}), head ${head}, base release/next: GitHub reports no checks`,
      ),
    });
    await mark("merge", { run: "garden" }, project.root);
    await taskBatch(
      { run: "garden" },
      project.root,
      Readable.from(["mark merge"]),
    );
    const pr = prs[0];
    if (!pr) throw new Error("Missing fixture PR.");
    pr.statusCheckRollup = [
      { name: "tests", status: "IN_PROGRESS", conclusion: "" },
      { name: "lint", status: "COMPLETED", conclusion: "FAILURE" },
    ];
    pr.headRefOid = "different";
    pr.state = "CLOSED";
    count = "3";
    const failed = await hostCheck({ run: "garden" }, project.root);
    expect(failed.code).toBe(2);
    for (const reason of [
      "is closed",
      "not the branch's last commit",
      "pending: tests",
      "failed: lint",
      "3 commits behind",
    ])
      expect(failed.message).toContain(reason);
    pr.state = "OPEN";
    pr.headRefOid = head;
    pr.statusCheckRollup = [
      { name: "tests", status: "COMPLETED", conclusion: "SUCCESS" },
    ];
    count = "0";
    expect(
      (await hostCheck({ run: "garden" }, project.root)).message,
    ).toContain("1 checks passed");
    count = "not a number";
    await expect(hostCheck({ run: "garden" }, project.root)).rejects.toThrow(
      "invalid behind_by",
    );
    await expect(
      mark("merge", { run: "garden" }, project.root),
    ).rejects.toThrow("invalid behind_by");
    pr.state = "MERGED";
    gh.mockClear();
    await mark("merge", { run: "garden" }, project.root);
    await taskBatch(
      { run: "garden" },
      project.root,
      Readable.from(["mark merge"]),
    );
    expect(gh.mock.calls.every(([args]) => args[0] === "pr")).toBe(true);
    prs = [];
    expect(await hostCheck({ run: "garden" }, project.root)).toMatchObject({
      code: 2,
      message: expect.stringContaining("no pull request"),
    });
    await expect(
      mark("merge", { run: "garden" }, project.root),
    ).rejects.toThrow("Open one");
    await expect(
      taskBatch({ run: "garden" }, project.root, Readable.from(["mark merge"])),
    ).rejects.toThrow("Line 1: There is no open pull request");
    vi.restoreAllMocks();
    await project.git("remote", "remove", "origin");
  });

  it("refuses host check in managed sessions, unmanaged runs and finished hosts", async () => {
    await expect(hostCheck({ run: "absent" }, project.root)).rejects.toThrow(
      "no managed host",
    );
    await project.start("repeat");
    await project.wait();
    vi.stubEnv(RUN_ENV, "garden");
    vi.stubEnv(PROJECT_ENV, project.root);
    await expect(hostCheck({ run: "garden" }, project.root)).rejects.toThrow(
      "conversation with the user",
    );
    vi.stubEnv(RUN_ENV, undefined);
    vi.stubEnv(PROJECT_ENV, undefined);
    await hostStop({ run: "garden", reason: "test over" }, project.root);
    await expect(hostCheck({ run: "garden" }, project.root)).rejects.toThrow(
      "is stopped",
    );
  });
});
