import { execFile } from "node:child_process";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  type BoardServer,
  type BoardServerOptions,
  BoardState,
  type TrackerSource,
} from "../src/board/server.js";
import type { BoardSnapshot } from "../src/board/types.js";
import { board, exportBoard } from "../src/commands/board.js";
import { mark, taskAdd } from "../src/commands/task.js";
import { appendEvent } from "../src/events/log.js";
import { createRepoTemplate, type RepoTemplate } from "./helpers/git-repo.js";
import { within } from "./helpers/timing.js";

vi.mock("../src/board/server.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../src/board/server.js")>();
  return {
    ...actual,
    startBoardServer: (options: BoardServerOptions) =>
      actual.startBoardServer({ ...options, listModels: null }),
  };
});

let root: string;
const servers: BoardServer[] = [];
let template: RepoTemplate;
const exec = promisify(execFile);

beforeAll(async () => {
  template = await createRepoTemplate({ files: { "README.md": "Example\n" } });
});

beforeEach(async () => {
  root = await template.copy("fenrir-board-cmd");
});

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
  await rm(root, { recursive: true, force: true, maxRetries: 20 });
});

afterAll(async () => template.dispose());

async function open(
  options: { run?: string; spec?: string; port?: string; out?: string },
  cwd = root,
) {
  const result = await board(options, cwd, () => {});
  if ("message" in result) throw new Error(result.message);
  if (!result.server) throw new Error("Expected a new foreground board.");
  servers.push(result.server);
  return { ...result, server: result.server };
}

describe("fenrir board command", () => {
  it("reuses a board and rejects another explicit port", async () => {
    const first = await open({ port: "0" });
    const again = await board({ run: "r2" }, root);
    expect(again).toEqual({ url: `${first.url}#run=r2` });
    const port = first.server.port === 1 ? "2" : "1";
    await expect(board({ port }, root)).rejects.toThrow("fenrir board --stop");
  });

  it.each(["run", "spec", "port", "out"])(
    "rejects --stop with --%s",
    async (key) => {
      await expect(board({ stop: true, [key]: "1" }, root)).rejects.toThrow(
        "--stop cannot be combined",
      );
    },
  );

  it("reports that there is no board to stop", async () => {
    expect(await board({ stop: true }, root)).toEqual({
      message: "No board is running for this project.",
    });
  });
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
        windowsHide: true,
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

describe("fenrir board --out", () => {
  const warnings: string[] = [];
  const write = (
    options: { run?: string; spec?: string; port?: string; out?: string },
    cwd = root,
    tracker: TrackerSource | null = null,
  ) =>
    exportBoard(options, cwd, (message) => warnings.push(message), {
      tracker,
    });
  const embedded = (html: string): BoardSnapshot =>
    JSON.parse(
      html.match(
        /<script type="application\/json" id="fenrir-snapshot">(.*?)<\/script>/,
      )?.[1] ?? "null",
    );
  /** Every file under the repository except Git's own, relative and sorted. */
  const listing = async () =>
    (await readdir(root, { recursive: true }))
      .map((entry) => entry.replaceAll("\\", "/"))
      .filter((entry) => entry !== ".git" && !entry.startsWith(".git/"))
      .sort();

  beforeEach(async () => {
    warnings.length = 0;
    await mkdir(join(root, ".fenrir"));
    await writeFile(join(root, "worker.md"), "Worker.");
    await writeFile(
      join(root, ".fenrir/config.yaml"),
      [
        "roles:",
        "  worker:",
        "    kind: codex",
        "    instructions: worker.md",
        "plan_partner: worker",
        "review:",
        "  role: worker",
        "  max_cycles: 1",
        "",
      ].join("\n"),
    );
    await mark("plan", { run: "r1", note: "start" }, root);
    await taskAdd(
      "t1",
      { run: "r1", title: "First task", owner: "host" },
      root,
    );
  });

  it("writes one self-contained page with every run, its detail and its replay log", async () => {
    const { path } = await write({ out: "board.html" });
    expect(path).toBe(join(root, "board.html"));
    const html = await readFile(path, "utf8");
    expect(html.startsWith("<!doctype html>")).toBe(true);
    expect(html).toContain('id="fenrir-snapshot"');
    expect(html).not.toContain('<meta name="fenrir-write-token"');
    const csp = html.indexOf('<meta http-equiv="Content-Security-Policy"');
    expect(csp).toBeGreaterThan(-1);
    expect(csp).toBeLessThan(html.indexOf("<style"));
    expect(csp).toBeLessThan(html.indexOf("<script"));
    const snapshot = embedded(html);
    expect(snapshot.overview.runs.map((run) => run.id)).toEqual(["r1"]);
    expect(snapshot.overview.tracker.state).toBe("not-github");
    expect(snapshot.runs.r1?.tasks.map((task) => task.id)).toEqual(["t1"]);
    expect(snapshot.replays?.r1).toMatchObject({ id: "r1", run: null });
    expect(snapshot.replays?.r1?.events).toHaveLength(2);
    expect(snapshot.specs).toEqual({});
    expect(snapshot.start).toBeUndefined();
    expect(warnings).toEqual([]);
    expect(await listing()).not.toContainEqual(expect.stringMatching(/\.tmp$/));
  });

  it("exports no launch arguments, commands or other settings", async () => {
    const file = join(root, ".fenrir/config.yaml");
    await mkdir(join(root, ".fenrir"), { recursive: true });
    await writeFile(
      file,
      `roles:
  worker:
    kind: codex
    instructions: private-packet.md
    launch_args: [--private-arg]
plan_partner: worker
review: { role: worker, max_cycles: 1 }
host: { kind: claude, launch_args: [--private-host-arg] }
verification: { test: private-check }
agents: { codex: { command: private-codex } }
skills:
  optional: [{ name: private-skill, source: private, fallback: private }]
`,
    );
    const { path } = await write({ out: "board.html" });
    const html = await readFile(path, "utf8");
    const config = embedded(html).overview.roles_config;
    expect(config.status).toBe("ok");
    expect(config.roles.map((role) => role.name)).toEqual(["worker"]);
    expect(config.settings).toBeNull();
    expect(html).not.toMatch(/private-(packet|arg|host-arg|check|codex|skill)/);
  });

  it("embeds the live sub-ticket lists without GitHub", async () => {
    await appendEvent(root, "r1", {
      source: "host",
      type: "task.added",
      task: "soil",
      title: "Prepare soil",
      owner: "worker",
      after: [],
      branch: "feat/soil",
    });
    const state = new BoardState(root, () => {});
    await state.poll();
    const { path } = await write({ out: "board.html" });
    const snapshot = embedded(await readFile(path, "utf8"));
    const expected = [
      {
        id: "soil",
        number: null,
        url: null,
        title: "Prepare soil",
        status: "ready",
        after: [],
        lane: null,
      },
    ];
    expect(snapshot.overview.runs[0]?.sub_tickets).toEqual(expected);
    expect(snapshot.runs.r1?.summary.sub_tickets).toEqual(expected);
    expect(snapshot.overview.tracking).toEqual(state.overview?.tracking);
    expect(snapshot.overview.tracking.columns.plan[0]?.sub_tickets).toEqual(
      expected,
    );
  });

  it("overwrites an existing file", async () => {
    await writeFile(join(root, "board.html"), "old");
    const { path } = await write({ out: "board.html" });
    expect(await readFile(path, "utf8")).toMatch(/^<!doctype html>/);
    expect(await listing()).not.toContainEqual(expect.stringMatching(/\.tmp$/));
  });

  it("opens on a run that is on the board, and on the overview with a warning otherwise", async () => {
    const known = await write({ out: "known.html", run: "r1" });
    expect(embedded(await readFile(known.path, "utf8")).start).toEqual({
      kind: "run",
      id: "r1",
    });
    expect(warnings).toEqual([]);
    const unknown = await write({ out: "unknown.html", run: "r2" });
    expect(
      embedded(await readFile(unknown.path, "utf8")).start,
    ).toBeUndefined();
    expect(warnings).toEqual([
      "Run r2 is not on the board; the file opens on the overview.",
    ]);
    const spec = await write({ out: "spec.html", spec: "42" });
    expect(embedded(await readFile(spec.path, "utf8")).start).toBeUndefined();
    expect(warnings).toHaveLength(2);
  });

  it.each([
    ["gh-missing", ["GitHub specs not included: GitHub CLI not installed."]],
    [
      "gh-unauthenticated",
      ["GitHub specs not included: GitHub CLI not logged in."],
    ],
    ["error", ["GitHub specs not included: Specs could not be synced."]],
    ["not-github", []],
    ["ok", []],
  ] as const)(
    "warns about GitHub specs only when they could not be read (%s)",
    async (state, expected) => {
      const tracker: TrackerSource = {
        poll: async () => ({
          status: { state, repo: null, synced_at: null, error: null },
          specs: [],
          loose: [],
          issues: [],
          details: new Map(),
        }),
      };
      const { path } = await write({ out: "board.html" }, root, tracker);
      expect(warnings).toEqual(expected);
      expect(
        embedded(await readFile(path, "utf8")).overview.tracker.state,
      ).toBe(state);
    },
  );

  it("writes relative to a linked worktree it runs from", async () => {
    const worktree = join(root, ".worktree", "feat", "x");
    await exec("git", ["worktree", "add", "-b", "feat/x", worktree], {
      cwd: root,
      windowsHide: true,
    });
    const { path } = await write({ out: "board.html" }, worktree);
    expect(path).toBe(join(worktree, "board.html"));
    const snapshot = embedded(await readFile(path, "utf8"));
    expect(snapshot.overview.project).toBe(basename(root));
    expect(Object.keys(snapshot.runs)).toEqual(["r1"]);
  });

  it.each([
    [{ out: "board.html", port: "0" }, "Pass --out or --port, not both."],
    [{ out: "" }, "--out needs a file path."],
    [
      { out: "board.html", run: "r1", spec: "42" },
      "Pass --run or --spec, not both.",
    ],
    [{ out: "board.html", run: "../x" }, "Invalid run"],
    [{ out: "board.html", spec: "0" }, "Invalid spec"],
    [{ out: "existing" }, "is a directory"],
    [{ out: join("missing", "board.html") }, "missing does not exist."],
    [{ out: join("afile", "board.html") }, "afile does not exist."],
  ])("rejects %j and writes nothing", async (options, message) => {
    await mkdir(join(root, "existing"));
    await writeFile(join(root, "afile"), "");
    const before = await listing();
    const error = await write(options).catch((cause: Error) => cause);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain(message);
    expect(await listing()).toEqual(before);
  });

  it("is not served: board() refuses --out", async () => {
    await expect(open({ out: "board.html" })).rejects.toThrow("--out");
  });
});
