import { execFile } from "node:child_process";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { BoardServer } from "../src/board/server.js";
import { board } from "../src/commands/board.js";
import { within } from "./helpers/timing.js";

const exec = promisify(execFile);
let root: string;
const servers: BoardServer[] = [];

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "fenrir-board-cmd-")));
  const git = (...args: string[]) => exec("git", args, { cwd: root });
  await git("init", "-b", "main");
  await git("config", "user.name", "Test User");
  await git("config", "user.email", "test@example.com");
  await writeFile(join(root, "README.md"), "Example\n");
  await git("add", "README.md");
  await git("commit", "-m", "test: initialize");
});

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
  await rm(root, { recursive: true, force: true, maxRetries: 20 });
});

async function open(
  options: { run?: string; spec?: string; port?: string },
  cwd = root,
) {
  const result = await board(options, cwd, () => {});
  servers.push(result.server);
  return result;
}

describe("fenrir board command", () => {
  it("prints a loopback URL that opens the given run", async () => {
    const { server, url } = await open({ port: "0", run: "r1" });
    expect(url).toBe(`http://127.0.0.1:${server.port}/#run=r1`);
  });

  it("finds the main checkout from a linked worktree", async () => {
    await exec(
      "git",
      ["worktree", "add", "-b", "feat/x", join(root, ".worktree", "feat", "x")],
      {
        cwd: root,
      },
    );
    const { server } = await open(
      { port: "0" },
      join(root, ".worktree", "feat", "x"),
    );
    const overview = await fetch(
      `http://127.0.0.1:${server.port}/api/overview`,
      {
        signal: AbortSignal.timeout(within(0.3)),
      },
    ).then((res) => res.json() as Promise<{ project: string }>);
    expect(overview.project).toBe(basename(root));
  });

  it.each(["abc", "-1", "65536", "1.5", ""])(
    "rejects --port %j",
    async (port) => {
      await expect(open({ port })).rejects.toThrow("Invalid port");
    },
  );

  it("prints a loopback URL that opens the given spec", async () => {
    const { server, url } = await open({ port: "0", spec: "42" });
    expect(url).toBe(`http://127.0.0.1:${server.port}/#spec=42`);
  });

  it.each(["0", "-1", "x", "1.5", "#42", ""])(
    "rejects --spec %j",
    async (spec) => {
      await expect(open({ port: "0", spec })).rejects.toThrow("Invalid spec");
    },
  );

  it("rejects --run together with --spec", async () => {
    await expect(open({ port: "0", run: "r1", spec: "42" })).rejects.toThrow(
      "not both",
    );
  });

  it.each(["", "../x", "a b"])("rejects --run %j", async (run) => {
    await expect(open({ port: "0", run })).rejects.toThrow("Invalid run");
  });
});
