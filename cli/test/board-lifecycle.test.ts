import { randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, get, type RequestListener, Server } from "node:http";
import { type AddressInfo, Server as SocketServer } from "node:net";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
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
import { stringify } from "yaml";
import {
  type BrowserOpener,
  ensureBoard,
  shouldStartBoard,
} from "../src/board/auto.js";
import {
  boardBuild,
  boardRecordPath,
  findBoard,
  readBoardRecord,
  withBoardLock,
} from "../src/board/identity.js";
import { BoardIdle } from "../src/board/idle.js";
import { type BoardServer, startBoardServer } from "../src/board/server.js";
import { board } from "../src/commands/board.js";
import { loadConfig } from "../src/config/index.js";
import { appendEvent, formatEvent } from "../src/events/log.js";
import { startDetached } from "../src/run/detached.js";
import { processExists } from "../src/run/process.js";
import { atomicWrite, createLock, projectPaths } from "../src/run/store.js";
import { createRepoTemplate, type RepoTemplate } from "./helpers/git-repo.js";
import { within } from "./helpers/timing.js";

vi.mock("node:fs/promises", async (original) => {
  const actual = await original<typeof import("node:fs/promises")>();
  return {
    ...actual,
    readFile: vi.fn(actual.readFile),
    open: vi.fn(actual.open),
    readdir: vi.fn(actual.readdir),
  };
});

let template: RepoTemplate;
let root: string;
let commonDir: string;
const servers: BoardServer[] = [];
const httpServers: Server[] = [];
const otherRoots: string[] = [];
beforeAll(async () => {
  template = await createRepoTemplate({
    files: {
      ".fenrir/config.yaml": stringify({
        roles: { worker: { kind: "codex", instructions: "worker.md" } },
        plan_partner: "worker",
        review: { role: "worker", max_cycles: 1 },
      }),
    },
  });
});
beforeEach(async () => {
  root = await template.copy("fenrir-board-life");
  commonDir = (await projectPaths(root)).commonDir;
  vi.stubEnv("FENRIR_BOARD_AUTO_START", "1");
  vi.stubEnv("CI", "");
  vi.stubEnv("SSH_CONNECTION", undefined);
  vi.stubEnv("SSH_TTY", undefined);
  vi.stubEnv("DISPLAY", ":1");
});
afterEach(async () => {
  try {
    await Promise.all(servers.splice(0).map((server) => server.close()));
    await board({ stop: true }, root);
  } finally {
    for (const server of httpServers.splice(0)) {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    vi.restoreAllMocks();
    vi.mocked(fs.readFile).mockReset();
    vi.mocked(fs.open).mockReset();
    vi.mocked(fs.readdir).mockReset();
    vi.unstubAllEnvs();
    for (const path of [root, ...otherRoots.splice(0)])
      await rm(path, { recursive: true, force: true, maxRetries: 20 });
  }
});
afterAll(async () => template.dispose());
const opener = () => vi.fn(async (_url: string) => {});
/** No page waits to reconnect here, so a test need not give one the full time. */
const ensure = (run: string, open: BrowserOpener) =>
  ensureBoard(root, run, { opener: open, reconnectMs: within(0.005) });
async function serve(
  options: {
    root?: string;
    build?: string;
    startedBy?: "auto" | "user";
    idleMs?: number;
  } = {},
) {
  const server = await startBoardServer({
    root,
    port: 0,
    tracker: null,
    listModels: null,
    pollMs: within(0.002),
    ...options,
  });
  servers.push(server);
  return server;
}
async function hint(port: number, values = {}) {
  await atomicWrite(
    boardRecordPath(commonDir),
    JSON.stringify({ id: randomUUID(), pid: process.pid, port, ...values }),
  );
}
async function http(handler: RequestListener) {
  const server = createServer(handler);
  httpServers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as AddressInfo).port;
}
async function oldBoard(startedBy: "auto" | "user" = "auto") {
  await startDetached(
    new URL("./fixtures/board-starter.ts", import.meta.url),
    {
      root,
      serve: startedBy,
      build: "old-build",
    },
    { cwd: root, label: "Old board", timeoutMs: within(0.3) },
  );
  const running = await findBoard(root, commonDir);
  if (!running) throw new Error("Old board did not start");
  return running;
}

describe("project board lifecycle", () => {
  it("keeps answering identity requests until record removal has finished", async () => {
    const first = await serve();
    const initial = await readBoardRecord(commonDir);
    const record = boardRecordPath(commonDir);
    const actual =
      await vi.importActual<typeof import("node:fs/promises")>(
        "node:fs/promises",
      );
    let held = false;
    let release = () => {};
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.mocked(fs.readFile).mockImplementation(
      async (...args: Parameters<typeof fs.readFile>) => {
        const text = await actual.readFile(...args);
        if (args[0] === record && !held) {
          held = true;
          await hold;
        }
        return text;
      },
    );
    const closing = first.close().then(
      () => undefined,
      (error: unknown) => error,
    );
    try {
      await vi.waitFor(() => expect(held).toBe(true), {
        timeout: within(0.2),
        interval: within(0.001),
      });
      const concurrent = await board({ port: "0" }, root);
      if ("message" in concurrent) throw new Error(concurrent.message);
      if (concurrent.server) servers.push(concurrent.server);
      expect(concurrent).toEqual({ url: first.url });
      expect(await findBoard(root, commonDir)).toMatchObject({
        id: initial?.id,
      });
    } finally {
      release();
      expect(await closing).toBeUndefined();
    }
    expect(await readBoardRecord(commonDir)).toBeNull();
    const successor = await board({ port: "0" }, root);
    if ("message" in successor || !successor.server)
      throw new Error("Expected a successor board");
    servers.push(successor.server);
    const running = await findBoard(root, commonDir);
    expect(running?.id).not.toBe(initial?.id);
    expect(running?.url).toBe(successor.url);
  });

  it("closes the listener even when record cleanup fails", async () => {
    const listening = vi.spyOn(SocketServer.prototype, "listen");
    const server = await serve();
    const socket = listening.mock.contexts.find(
      (value): value is Server => value instanceof Server,
    );
    const actual =
      await vi.importActual<typeof import("node:fs/promises")>(
        "node:fs/promises",
      );
    vi.mocked(fs.readFile).mockImplementation(
      async (...args: Parameters<typeof fs.readFile>) => {
        if (args[0] === boardRecordPath(commonDir))
          throw new Error("Record cleanup failed");
        return actual.readFile(...args);
      },
    );
    try {
      expect(socket).toBeDefined();
      await expect(server.close()).rejects.toThrow("Record cleanup failed");
      await expect(
        fetch(`${server.url}api/board`, {
          signal: AbortSignal.timeout(within(0.1)),
        }),
      ).rejects.toThrow();
    } finally {
      vi.mocked(fs.readFile).mockReset();
      servers.splice(servers.indexOf(server), 1);
      if (socket) {
        socket.closeAllConnections();
        await new Promise<void>((resolve) => socket.close(() => resolve()));
      }
    }
  });

  it("keeps every line of a config error in a one-line failure notice", async () => {
    const path = join(root, ".fenrir/config.yaml");
    await writeFile(
      path,
      `${await readFile(path, "utf8")}\nboard:\n  auto_start: invalid\n  "unknown  field": true\n`,
    );
    const failure = await loadConfig(root).catch((error: unknown) => error);
    if (!(failure instanceof Error))
      throw new Error("Expected an invalid config");
    expect(failure.message).toContain("\n");
    const open = opener();
    const result = await ensure("one", open);
    expect(result).toMatch(/^The board did not start: /);
    expect(result).not.toMatch(/[\r\n\u2028\u2029]/);
    for (const line of failure.message.split("\n"))
      expect(result).toContain(line.trim());
    expect(open).not.toHaveBeenCalled();
    expect(await readBoardRecord(commonDir)).toBeNull();
  });
  it("outlives the process that started it", async () => {
    await startDetached(
      new URL("./fixtures/board-starter.ts", import.meta.url),
      { root },
      {
        cwd: root,
        label: "Board starter",
        timeoutMs: within(0.4),
      },
    );
    const pid = Number(await readFile(join(root, "starter.pid"), "utf8"));
    const deadline = Date.now() + within(0.3);
    while (processExists(pid)) {
      if (Date.now() >= deadline) throw new Error("Starter did not exit");
      await sleep(within(0.001));
    }
    expect(await findBoard(root, commonDir)).not.toBeNull();
  });

  it("kills a detached process that never reports ready, even if it ignores SIGTERM", async () => {
    const file = join(root, "hanging.pid");
    await expect(
      startDetached(
        new URL("./fixtures/board-hanging.cjs", import.meta.url),
        { file },
        {
          cwd: root,
          label: "Hanging board",
          timeoutMs: within(0.08),
        },
      ),
    ).rejects.toThrow("did not start within");
    const pid = Number(await readFile(file, "utf8"));
    const deadline = Date.now() + within(0.2);
    while (processExists(pid)) {
      if (Date.now() >= deadline) throw new Error("Timed out process survived");
      await sleep(within(0.001));
    }
    expect(await readBoardRecord(commonDir)).toBeNull();
  });

  it("reports a worker startup error before ready", async () => {
    await expect(
      startDetached(
        new URL("../src/board/worker.ts", import.meta.url),
        {
          root,
          commonDir: join(root, "missing-directory"),
          build: "test",
        },
        { cwd: root, label: "Board", timeoutMs: within(0.2) },
      ),
    ).rejects.toThrow("ENOENT");
    expect(await readBoardRecord(commonDir)).toBeNull();
  });

  it("keeps --out independent of a running process and record", async () => {
    const server = await serve();
    const record = await readFile(boardRecordPath(commonDir), "utf8");
    const { exportBoard } = await import("../src/commands/board.js");
    await exportBoard({ out: "snapshot.html" }, root, () => {}, {
      tracker: null,
    });
    expect(await readFile(boardRecordPath(commonDir), "utf8")).toBe(record);
    expect((await fetch(`${server.url}api/board`)).status).toBe(200);
  });

  it("starts one detached board for concurrent callers and opens one browser", async () => {
    const open = opener();
    const lines = await Promise.all([ensure("one", open), ensure("two", open)]);
    const running = await findBoard(root, commonDir);
    expect(running).toMatchObject({ started_by: "auto", root });
    expect(running?.pid).not.toBe(process.pid);
    expect(open).toHaveBeenCalledTimes(1);
    expect(lines).toEqual([
      `Board: ${running?.url}#run=one`,
      `Board: ${running?.url}#run=two`,
    ]);
    expect(await ensure("three", open)).toBe(
      `Board: ${running?.url}#run=three`,
    );
    expect(open).toHaveBeenCalledTimes(1);
    expect(await board({ stop: true }, root)).toEqual({
      message: `Stopped the board at ${running?.url}.`,
    });
    expect(processExists(running?.pid ?? process.pid)).toBe(false);
    expect(await readBoardRecord(commonDir)).toBeNull();
  });

  it("reports opener failure but keeps the new board", async () => {
    expect(
      await ensure("one", async () => {
        throw new Error("no opener");
      }),
    ).toMatch(/\(the browser could not be opened: no opener\)$/);
    expect(await findBoard(root, commonDir)).not.toBeNull();
  });

  it("keeps a hand-started board from another build and warns", async () => {
    const server = await serve({ build: "old" });
    const open = opener();
    expect(await ensure("one", open)).toBe(
      `Board: ${server.url}#run=one (runs another version of fenrir; restart it)`,
    );
    expect(open).not.toHaveBeenCalled();
    const warn = vi.fn();
    expect(await board({ spec: "42" }, root, warn)).toEqual({
      url: `${server.url}#spec=42`,
    });
    expect(warn).toHaveBeenCalledWith(
      "The board runs another version of fenrir and should be restarted.",
    );
  });

  it("replaces an automatic board from another build on the same port", async () => {
    const old = await oldBoard();
    const open = opener();
    expect(await ensure("two", open)).toBe(`Board: ${old.url}#run=two`);
    const next = await findBoard(root, commonDir);
    expect(next).toMatchObject({ port: old.port, build: await boardBuild() });
    expect(next?.id).not.toBe(old.id);
    expect(processExists(old.pid)).toBe(false);
    expect(open).not.toHaveBeenCalled();
  });

  it("opens one browser over several runs with an update of fenrir between them", async () => {
    const open = opener();
    await ensure("one", open);
    expect(open).toHaveBeenCalledTimes(1);
    await board({ stop: true }, root);
    // The same board as before, except that it runs the code before the update.
    const old = await oldBoard();
    await ensure("two", open);
    await ensure("three", open);
    expect((await findBoard(root, commonDir))?.id).not.toBe(old.id);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("opens no second page when one left open reconnects to a killed board's port", async () => {
    const old = await oldBoard();
    process.kill(old.pid, "SIGKILL");
    const page = new AbortController();
    const reconnect = async () => {
      while (!page.signal.aborted) {
        await fetch(`${old.url}api/events`, { signal: page.signal })
          .then((response) => response.text())
          .catch(() => sleep(within(0.001)));
      }
    };
    const reconnecting = reconnect();
    const open = opener();
    try {
      expect(
        await ensureBoard(root, "one", {
          opener: open,
          reconnectMs: within(0.3),
        }),
      ).toBe(`Board: ${old.url}#run=one`);
      expect(open).not.toHaveBeenCalled();
    } finally {
      page.abort();
      await reconnecting;
    }
  });

  it("does not count or answer a page of another project", async () => {
    const server = await serve();
    const pages = async () =>
      (await fetch(`${server.url}api/pages`)).json() as Promise<unknown>;
    await expect(
      fetch(`${server.url}api/events?project=0123456789abcdef`),
    ).rejects.toThrow();
    expect(await pages()).toEqual({ connected: false });
    const html = await (await fetch(server.url)).text();
    const project = /data-project="([0-9a-f]+)"/.exec(html)?.[1];
    const page = new AbortController();
    const response = await fetch(`${server.url}api/events?project=${project}`, {
      signal: page.signal,
    });
    expect(response.status).toBe(200);
    expect(await pages()).toEqual({ connected: true });
    page.abort();
  });

  it("replaces an old automatic board with a foreground user board", async () => {
    const old = await oldBoard();
    const result = await board({}, root);
    if ("message" in result || !result.server)
      throw new Error("Expected foreground board");
    servers.push(result.server);
    expect(result.url).toBe(old.url);
    expect(processExists(old.pid)).toBe(false);
    expect(await findBoard(root, commonDir)).toMatchObject({
      build: await boardBuild(),
      started_by: "user",
    });
  });

  it("stops a board started by hand", async () => {
    const running = await oldBoard("user");
    expect(await board({ stop: true }, root)).toEqual({
      message: `Stopped the board at ${running.url}.`,
    });
    expect(processExists(running.pid)).toBe(false);
    expect(await readBoardRecord(commonDir)).toBeNull();
  });

  it("exits the automatic worker after its idle period", async () => {
    await startDetached(
      new URL("../src/board/worker.ts", import.meta.url),
      {
        root,
        commonDir,
        port: 0,
        idleMs: within(0.02),
      },
      { cwd: root, label: "Idle board", timeoutMs: within(0.3) },
    );
    const running = await findBoard(root, commonDir);
    if (!running) throw new Error("Missing idle board");
    const deadline = Date.now() + within(0.2);
    while (processExists(running.pid)) {
      if (Date.now() >= deadline) throw new Error("Idle worker did not exit");
      await sleep(within(0.002));
    }
    expect(await readBoardRecord(commonDir)).toBeNull();
  });

  it.each(["not-board", "other-id", "other-pid", "other-root", "invalid"])(
    "ignores a stale hint (%s) without signalling its live pid",
    async (kind) => {
      const id = randomUUID();
      const port = await http((_req, res) =>
        res.end(
          JSON.stringify({
            app: kind === "not-board" ? "other" : "fenrir-board",
            id: kind === "other-id" ? randomUUID() : id,
            pid: kind === "other-pid" ? process.pid + 1 : process.pid,
            root: kind === "other-root" ? join(root, "elsewhere") : root,
            build: "test",
            started_by: kind === "invalid" ? "unknown" : "user",
          }),
        ),
      );
      await hint(port, { id });
      expect(await findBoard(root, commonDir)).toBeNull();
      expect(await board({ stop: true }, root)).toEqual({
        message: "No board is running for this project.",
      });
      expect(processExists(process.pid)).toBe(true);
      expect(await ensure("one", opener())).toMatch(/^Board: /);
    },
  );

  it("ignores a copied record from another project", async () => {
    const other = await template.copy("fenrir-other-board");
    otherRoots.push(other);
    const server = await serve({ root: other });
    const paths = await projectPaths(other);
    await writeFile(
      boardRecordPath(commonDir),
      await readFile(boardRecordPath(paths.commonDir)),
    );
    expect(await board({ stop: true }, root)).toEqual({
      message: "No board is running for this project.",
    });
    expect((await fetch(`${server.url}api/board`)).status).toBe(200);
  });

  it("ignores a refused connection even if its recorded pid is alive", async () => {
    const port = await http((_req, res) => res.end());
    const server = httpServers.pop();
    if (!server) throw new Error("Missing server");
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await hint(port);
    expect(await board({ stop: true }, root)).toEqual({
      message: "No board is running for this project.",
    });
    expect(processExists(process.pid)).toBe(true);
  });

  it("ignores a record with a pid outside the operating system's range", async () => {
    const port = await http(() => {});
    await hint(port, { pid: Number.MAX_SAFE_INTEGER });
    expect(await readBoardRecord(commonDir)).toBeNull();
    expect(await board({ stop: true }, root)).toEqual({
      message: "No board is running for this project.",
    });
  });

  it("refuses to duplicate a connected but unresponsive board", async () => {
    await hint(await http(() => {}));
    const open = opener();
    expect(await ensure("one", open)).toMatch(
      /^The board did not start: .*did not answer within 1 second/,
    );
    expect(open).not.toHaveBeenCalled();
    await expect(board({ stop: true }, root)).rejects.toThrow("did not answer");
    await rm(boardRecordPath(commonDir));
  });

  it("publishes identity, protects Host, supports HEAD, and only removes its own record", async () => {
    const server = await serve();
    const response = await fetch(`${server.url}api/board`);
    const identity = await response.json();
    expect(identity).toMatchObject({
      app: "fenrir-board",
      pid: process.pid,
      root,
      started_by: "user",
      build: await boardBuild(),
    });
    expect(await readBoardRecord(commonDir)).toEqual({
      id: identity.id,
      pid: process.pid,
      port: server.port,
    });
    expect(
      await (await fetch(`${server.url}api/board`, { method: "HEAD" })).text(),
    ).toBe("");
    const status = await new Promise<number | undefined>((resolve, reject) => {
      get(
        `${server.url}api/board`,
        { headers: { Host: "evil.example" } },
        (res) => {
          res.resume();
          resolve(res.statusCode);
        },
      ).on("error", reject);
    });
    expect(status).toBe(403);
    await hint(server.port);
    const replacement = await readBoardRecord(commonDir);
    await server.close();
    expect(await readBoardRecord(commonDir)).toEqual(replacement);
  });

  it("keeps a connected page alive and closes an unused automatic board", async () => {
    const duration = within(0.004);
    const server = await serve({ startedBy: "auto", idleMs: duration });
    const response = await new Promise<import("node:http").IncomingMessage>(
      (resolve) => {
        get(`${server.url}api/events`, resolve);
      },
    );
    response.resume();
    try {
      await sleep(duration * 3);
      expect(await findBoard(root, commonDir)).not.toBeNull();
    } finally {
      response.destroy();
    }
    const deadline = Date.now() + within(0.3);
    while (await readBoardRecord(commonDir)) {
      if (Date.now() >= deadline) throw new Error("Idle board did not close");
      await sleep(within(0.002));
    }
  });

  it("hashes relative names and contents, with stable output for identical files", async () => {
    const directory = join(root, "hash");
    await mkdir(directory);
    await writeFile(join(directory, "one"), "a");
    const first = await boardBuild(directory);
    await writeFile(join(directory, "one"), "a");
    expect(await boardBuild(directory)).toBe(first);
    await writeFile(join(directory, "one"), "b");
    expect(await boardBuild(directory)).not.toBe(first);
    await rm(join(directory, "one"));
    await writeFile(join(directory, "two"), "a");
    expect(await boardBuild(directory)).not.toBe(first);
  });

  it("serializes lock holders and recovers a dead owner", async () => {
    const lock = join(commonDir, "fenrir-board.lock");
    await writeFile(lock, `2147483647\n${randomUUID()}\n`);
    let active = 0;
    await Promise.all(
      [1, 2].map(() =>
        withBoardLock(commonDir, async () => {
          expect(active++).toBe(0);
          await sleep(within(0.001));
          active--;
        }),
      ),
    );
    expect(await createLock(lock)).toBe(true);
    await rm(lock);
  });
});

describe("automatic board eligibility", () => {
  const disabled = [
    { FENRIR_BOARD_AUTO_START: "0" },
    { CI: "1" },
    { CI: "true" },
    { SSH_CONNECTION: "ssh" },
    { SSH_TTY: "tty" },
    { SSH_CONNECTION: "" },
    { SSH_TTY: "" },
  ];
  it.each(disabled)("starts nothing for %j", async (env) => {
    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
    expect(await ensure("one", opener())).toBeUndefined();
    expect(await readBoardRecord(commonDir)).toBeNull();
  });
  it("starts nothing when the config disables it", async () => {
    const path = join(root, ".fenrir/config.yaml");
    await writeFile(
      path,
      `${await readFile(path, "utf8")}\nboard:\n  auto_start: false\n`,
    );
    expect(await ensure("one", opener())).toBeUndefined();
    expect(await readBoardRecord(commonDir)).toBeNull();
  });
  it("is a pure decision for config, environment and platform", () => {
    const config = { board: { auto_start: true } };
    expect(shouldStartBoard(config, {}, "linux")).toBe(false);
    expect(shouldStartBoard(config, { DISPLAY: "" }, "linux")).toBe(false);
    expect(
      shouldStartBoard(config, { WAYLAND_DISPLAY: "wayland" }, "linux"),
    ).toBe(true);
    for (const CI of ["", "0", "false"])
      expect(shouldStartBoard(config, { CI }, "win32")).toBe(true);
    expect(shouldStartBoard(config, {}, "darwin")).toBe(true);
    expect(
      shouldStartBoard({ board: { auto_start: false } }, {}, "win32"),
    ).toBe(false);
  });
  it.runIf(process.platform === "linux")(
    "starts nothing on Linux without a display",
    async () => {
      vi.stubEnv("DISPLAY", "");
      vi.stubEnv("WAYLAND_DISPLAY", "");
      expect(await ensure("one", opener())).toBeUndefined();
      expect(await readBoardRecord(commonDir)).toBeNull();
    },
  );
});

describe("idle runs", () => {
  it("expires after both a recorded agent and its monitor died, without repairing the run", async () => {
    const directory = join(root, ".fenrir/runs/forgotten");
    await mkdir(directory, { recursive: true });
    const deadPid = 2_147_483_647;
    expect(processExists(deadPid)).toBe(false);
    const record = JSON.stringify({
      id: "forgotten",
      agents: [
        {
          name: "worker",
          role: "worker",
          kind: "codex",
          session_id: null,
          pid: deadPid,
          monitor_pid: deadPid,
          worktree: root,
          log: "agent.log",
          status: "running",
          exit_code: null,
          started_at: new Date(0).toISOString(),
          ended_at: null,
          final_message_file: "message.txt",
        },
      ],
    });
    const run = join(directory, "run.json");
    await writeFile(run, record);
    await writeFile(
      join(directory, "events.jsonl"),
      formatEvent(
        "forgotten",
        {
          source: "host",
          type: "phase.marked",
          phase: "build",
        },
        new Date(0),
      ),
    );
    const duration = within(0.01);
    const idle = new BoardIdle(root, duration);
    expect(await idle.expired(0, duration * 10)).toBe(false);
    expect(await idle.expired(0, duration * 11)).toBe(true);
    expect(await idle.expired(0, duration * 20)).toBe(true);
    expect(await readFile(run, "utf8")).toBe(record);
  });

  it("reads event bytes once, then only appended bytes, and skips connected pages", async () => {
    const directory = join(root, ".fenrir/runs/one");
    await mkdir(directory, { recursive: true });
    const log = join(directory, "events.jsonl");
    const first = formatEvent(
      "one",
      { source: "host", type: "phase.marked", phase: "plan" },
      new Date(0),
    );
    await writeFile(log, first.repeat(1000));
    let bytesRead = 0;
    const actual =
      await vi.importActual<typeof import("node:fs/promises")>(
        "node:fs/promises",
      );
    const read = actual.readFile;
    vi.mocked(fs.readFile).mockImplementation(
      async (...args: Parameters<typeof fs.readFile>) => {
        const result = await read(...args);
        if (args[0] === log) bytesRead += Buffer.byteLength(result);
        return result;
      },
    );
    const open = actual.open;
    vi.mocked(fs.open).mockImplementation(
      async (...args: Parameters<typeof fs.open>) => {
        const handle = await open(...args);
        if (args[0] === log) {
          const original = handle.read.bind(handle);
          vi.spyOn(handle, "read").mockImplementation(
            async (...params: Parameters<typeof handle.read>) => {
              const result = await original(...params);
              bytesRead += result.bytesRead;
              return result;
            },
          );
        }
        return handle;
      },
    );
    const duration = within(0.01);
    const idle = new BoardIdle(root, duration);
    expect(await idle.expired(1, duration * 10)).toBe(false);
    expect(bytesRead).toBe(0);
    expect(await idle.expired(0, duration * 10)).toBe(false);
    expect(bytesRead).toBe(Buffer.byteLength(first) * 1000);
    expect(await idle.expired(0, duration * 11)).toBe(true);
    expect(await idle.expired(0, duration * 12)).toBe(true);
    expect(bytesRead).toBe(Buffer.byteLength(first) * 1000);
    const next = formatEvent(
      "one",
      { source: "host", type: "phase.marked", phase: "build" },
      new Date(duration * 12),
    );
    await fs.appendFile(log, next);
    expect(await idle.expired(0, duration * 12)).toBe(false);
    expect(bytesRead).toBe(
      Buffer.byteLength(first) * 1000 + Buffer.byteLength(next),
    );
    expect(await idle.expired(0, duration * 13)).toBe(false);
    expect(await idle.expired(0, duration * 14)).toBe(true);
    expect(bytesRead).toBe(
      Buffer.byteLength(first) * 1000 + Buffer.byteLength(next),
    );
    await fs.appendFile(
      log,
      formatEvent(
        "one",
        { source: "host", type: "phase.marked", phase: "build" },
        new Date(duration * 14),
      ),
    );
    expect(await idle.expired(0, duration * 14)).toBe(false);
    await writeFile(log, first);
    expect(await idle.expired(0, duration * 14)).toBe(false);
    expect(await idle.expired(0, duration * 15)).toBe(true);
  });
  it("keeps an unmanaged run with a running agent open, even without recent events", async () => {
    const directory = join(root, ".fenrir/runs/one");
    await mkdir(directory, { recursive: true });
    const agent = {
      name: "worker",
      role: "worker",
      kind: "codex",
      session_id: null,
      pid: process.pid,
      worktree: root,
      log: "agent.log",
      status: "running",
      exit_code: null,
      started_at: new Date(0).toISOString(),
      ended_at: null,
      final_message_file: "message.txt",
    };
    const path = join(directory, "run.json");
    await writeFile(path, JSON.stringify({ id: "one", agents: [agent] }));
    const duration = within(0.01);
    const idle = new BoardIdle(root, duration);
    expect(await idle.expired(0, duration * 10)).toBe(false);
    expect(await idle.expired(0, duration * 20)).toBe(false);
    await writeFile(
      path,
      JSON.stringify({
        id: "one",
        agents: [{ ...agent, status: "succeeded" }],
      }),
    );
    expect(await idle.expired(0, duration * 30)).toBe(false);
    expect(await idle.expired(0, duration * 31)).toBe(true);
  });
  it("resets the uninterrupted idle interval for pages and recent unmanaged runs", async () => {
    const duration = within(0.01);
    const idle = new BoardIdle(root, duration);
    expect(await idle.expired(0, 0)).toBe(false);
    expect(await idle.expired(1, duration * 2)).toBe(false);
    expect(await idle.expired(0, duration * 3)).toBe(false);
    expect(await idle.expired(0, duration * 4)).toBe(true);
    await appendEvent(root, "one", {
      source: "host",
      type: "phase.marked",
      phase: "plan",
    });
    const now = Date.now();
    expect(await idle.expired(0, now)).toBe(false);
    expect(await idle.expired(0, now + duration)).toBe(false);
    expect(await idle.expired(0, now + duration * 2)).toBe(true);
  });
  it("bounds unreadable run errors without renewing their grace period", async () => {
    await mkdir(join(root, ".fenrir/runs/broken"), { recursive: true });
    await writeFile(join(root, ".fenrir/runs/broken/host.json"), "bad");
    const duration = within(0.01);
    const idle = new BoardIdle(root, duration);
    expect(await idle.expired(0, 0)).toBe(false);
    expect(await idle.expired(0, duration)).toBe(false);
    expect(await idle.expired(0, duration * 2)).toBe(true);
    expect(await idle.expired(0, duration * 3)).toBe(true);
  });

  it("gives a recovered run a fresh grace period for a later error", async () => {
    const directory = join(root, ".fenrir/runs/broken");
    await mkdir(directory, { recursive: true });
    const file = join(directory, "host.json");
    await writeFile(file, "bad");
    const duration = within(0.01);
    const idle = new BoardIdle(root, duration);
    expect(await idle.expired(0, 0)).toBe(false);
    expect(await idle.expired(0, duration)).toBe(false);
    expect(await idle.expired(0, duration * 2)).toBe(true);
    await rm(file);
    expect(await idle.expired(0, duration * 3)).toBe(true);
    await writeFile(file, "a different error");
    expect(await idle.expired(0, duration * 10)).toBe(false);
    expect(await idle.expired(0, duration * 11)).toBe(false);
    expect(await idle.expired(0, duration * 12)).toBe(true);
    expect(await idle.expired(0, duration * 13)).toBe(true);
  });

  it("forgets the errors of deleted runs", async () => {
    const directory = join(root, ".fenrir/runs/deleted");
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, "host.json"), "bad");
    const duration = within(0.01);
    const idle = new BoardIdle(root, duration);
    expect(await idle.expired(0, 0)).toBe(false);
    expect(await idle.expired(0, duration)).toBe(false);
    expect(await idle.expired(0, duration * 2)).toBe(true);
    await rm(directory, { recursive: true });
    expect(await idle.expired(0, duration * 3)).toBe(true);
    await mkdir(directory);
    await writeFile(join(directory, "host.json"), "new run error");
    expect(await idle.expired(0, duration * 10)).toBe(false);
    expect(await idle.expired(0, duration * 11)).toBe(false);
    expect(await idle.expired(0, duration * 12)).toBe(true);
  });

  it("ends the run-list error after a successful listing", async () => {
    const directory = join(root, ".fenrir/runs");
    const actual =
      await vi.importActual<typeof import("node:fs/promises")>(
        "node:fs/promises",
      );
    let unreadable = true;
    vi.mocked(fs.readdir).mockImplementation(
      async (...args: Parameters<typeof fs.readdir>) => {
        if (args[0] === directory && unreadable)
          throw new Error("Cannot list runs");
        return actual.readdir(...args);
      },
    );
    const duration = within(0.01);
    const idle = new BoardIdle(root, duration);
    expect(await idle.expired(0, 0)).toBe(false);
    expect(await idle.expired(0, duration)).toBe(false);
    expect(await idle.expired(0, duration * 2)).toBe(true);
    unreadable = false;
    expect(await idle.expired(0, duration * 3)).toBe(true);
    unreadable = true;
    expect(await idle.expired(0, duration * 10)).toBe(false);
    expect(await idle.expired(0, duration * 11)).toBe(false);
    expect(await idle.expired(0, duration * 12)).toBe(true);
    expect(await idle.expired(0, duration * 13)).toBe(true);
  });
});
