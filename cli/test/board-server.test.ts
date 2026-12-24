import {
  appendFile,
  mkdir,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { createServer, request } from "node:http";
import { type AddressInfo, connect } from "node:net";
import { basename, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import { stringify } from "yaml";
import { readRoleConfig } from "../src/board/config.js";
import { collectBoardSnapshot } from "../src/board/export.js";
import type { TrackerSnapshot } from "../src/board/github.js";
import { boardCsp } from "../src/board/page.js";
import {
  type BoardServer,
  BoardState,
  startBoardServer,
  type TrackerSource,
} from "../src/board/server.js";
import { buildSpecDetail, type RawIssue } from "../src/board/tickets.js";
import type { BoardOverview, RunDetail } from "../src/board/types.js";
import { mark, taskAdd, taskSet } from "../src/commands/task.js";
import { EFFORT_LEVELS } from "../src/config/schema.js";
import { appendEvent, eventsFile } from "../src/events/log.js";
import { createRepoTemplate, type RepoTemplate } from "./helpers/git-repo.js";
import { within } from "./helpers/timing.js";

let root: string;
let board: BoardServer | undefined;
let template: RepoTemplate;

beforeAll(async () => {
  template = await createRepoTemplate({
    files: {
      "worker.md": "Worker.",
      ".fenrir/config.yaml": stringify({
        roles: { worker: { kind: "codex", instructions: "worker.md" } },
        plan_partner: "worker",
        review: { role: "worker", max_cycles: 1 },
      }),
    },
  });
});

beforeEach(async () => {
  root = await template.copy("fenrir-board");
  await mark("plan", { run: "r1", note: "start" }, root);
  await taskAdd(
    "t1",
    { run: "r1", title: "First <b>task</b>", owner: "host" },
    root,
  );
  await writeFile(join(root, ".fenrir/runs/r1/plan.md"), "# Plan\n");
  await mkdir(join(root, ".fenrir/runs/r1/logs"));
  await writeFile(join(root, ".fenrir/runs/r1/logs/agent.log"), "secret");
});

describe("board config", () => {
  it("returns no host without a host section and reads role effort settings", async () => {
    expect(new BoardState(root, () => {}).rolesConfig.host).toBeNull();
    const config = await readRoleConfig(root, new Map());
    expect(config.status).toBe("ok");
    expect(config.host).toBeNull();
    expect(config.roles[0]).toMatchObject({
      model: null,
      effort: null,
      efforts: EFFORT_LEVELS.codex,
      effort_locked_by_launch_args: false,
      locked_by_launch_args: false,
    });
  });

  it("reads configured host and role values and distinguishes launch argument locks", async () => {
    await writeFile(
      join(root, ".fenrir/config.yaml"),
      stringify({
        host: {
          kind: "claude",
          model: "host-model",
          effort: "high",
          launch_args: [],
        },
        roles: {
          codex: {
            kind: "codex",
            packet: "worker",
            launch_args: ["-c", 'model_reasoning_effort="high"'],
          },
          agyArgs: {
            kind: "agy",
            packet: "worker",
            launch_args: ["--model", "gemini-x-high"],
          },
          agyModel: { kind: "agy", packet: "worker", model: "gemini-x-high" },
        },
        plan_partner: "codex",
        review: { role: "agyModel", max_cycles: 1 },
      }),
    );
    const config = await readRoleConfig(
      root,
      new Map([["claude", ["host-used"]]]),
    );
    expect(config.status).toBe("ok");
    expect(config.host).toEqual({
      name: "host",
      kind: "claude",
      model: "host-model",
      effort: "high",
      efforts: EFFORT_LEVELS.claude,
      candidates: [],
      used: ["host-used"],
      locked_by_launch_args: false,
      effort_locked_by_launch_args: false,
    });
    expect(
      config.roles.map(
        ({
          name,
          model,
          effort,
          efforts,
          locked_by_launch_args,
          effort_locked_by_launch_args,
        }) => ({
          name,
          model,
          effort,
          efforts,
          locked_by_launch_args,
          effort_locked_by_launch_args,
        }),
      ),
    ).toEqual([
      {
        name: "codex",
        model: null,
        effort: "high",
        efforts: EFFORT_LEVELS.codex,
        locked_by_launch_args: false,
        effort_locked_by_launch_args: true,
      },
      {
        name: "agyArgs",
        model: "gemini-x-high",
        effort: "high",
        efforts: EFFORT_LEVELS.agy,
        locked_by_launch_args: true,
        effort_locked_by_launch_args: true,
      },
      {
        name: "agyModel",
        model: "gemini-x-high",
        effort: null,
        efforts: EFFORT_LEVELS.agy,
        locked_by_launch_args: false,
        effort_locked_by_launch_args: false,
      },
    ]);
  });

  it("reads a managed host's model and effort from launch arguments", async () => {
    await writeFile(
      join(root, ".fenrir/config.yaml"),
      stringify({
        host: {
          kind: "claude",
          launch_args: ["--model", "host-args", "--effort", "low"],
        },
        roles: { worker: { kind: "codex", packet: "worker" } },
        plan_partner: "worker",
        review: { role: "worker", max_cycles: 1 },
      }),
    );
    expect((await readRoleConfig(root, new Map())).host).toMatchObject({
      name: "host",
      model: "host-args",
      effort: "low",
      locked_by_launch_args: true,
      effort_locked_by_launch_args: true,
    });
  });

  it.each(["missing", "duplicate", "yaml", "schema", "aliases"])(
    "returns a null host for a %s config",
    async (state) => {
      const path = join(root, ".fenrir/config.yaml");
      if (state === "missing") await rm(path);
      else if (state === "duplicate") {
        await mkdir(join(root, ".agents"), { recursive: true });
        await writeFile(
          join(root, ".agents/fenrir.yaml"),
          await readFile(path),
        );
      } else {
        const text =
          state === "yaml"
            ? "host: ["
            : state === "aliases"
              ? "host: &a [*a]"
              : "host: {}";
        await writeFile(path, text);
      }
      const config = await readRoleConfig(root, new Map());
      expect(config.status).toBe(state === "missing" ? "missing" : "invalid");
      expect(config.host).toBeNull();
    },
  );

  it("keeps current config effort out of old lanes and includes all host models in live and exported data", async () => {
    await writeFile(
      join(root, ".fenrir/config.yaml"),
      stringify({
        host: {
          kind: "claude",
          model: "host-current",
          effort: "high",
          launch_args: [],
        },
        roles: { worker: { kind: "claude", packet: "worker", effort: "max" } },
        plan_partner: "worker",
        review: { role: "worker", max_cycles: 1 },
      }),
    );
    const events = [
      {
        source: "cli",
        type: "host.turn_started",
        turn: 1,
        model: "host-old",
        effort: "low",
      },
      {
        source: "cli",
        type: "host.turn_ended",
        turn: 1,
        status: "succeeded",
        model: "host-reported",
      },
      {
        source: "cli",
        type: "agent.dispatched",
        agent: "builder",
        attempt: 1,
        role: "worker",
        kind: "claude",
        branch: "feat/example",
        task: null,
        resumed: false,
        model: "worker-used",
      },
      { source: "cli", type: "host.turn_started", turn: 2, model: "host-new" },
    ];
    await appendFile(
      eventsFile(root, "r1"),
      `${events
        .map((event, index) =>
          JSON.stringify({
            ...event,
            run: "r1",
            at: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
          }),
        )
        .join("\n")}\n`,
    );
    const state = new BoardState(root, () => {});
    await state.poll();
    expect(state.rolesConfig.roles[0]?.effort).toBe("max");
    expect(state.detail("r1")?.lanes[0]?.effort).toBeNull();
    const expected = ["host-new", "worker-used", "host-reported", "host-old"];
    expect(state.rolesConfig.host?.used).toEqual(expected);
    expect(state.rolesConfig.roles[0]?.used).toEqual(expected);
    expect(state.detail("r1")?.summary.host).toMatchObject({
      model: "host-new",
      effort: null,
    });
    const exported = await collectBoardSnapshot({ root, tracker: null });
    expect(exported.overview.roles_config.host?.used).toEqual(expected);
    expect(exported.runs.r1?.lanes[0]?.effort).toBeNull();
  });

  it("reports a directory config as invalid", async () => {
    await rm(join(root, ".fenrir/config.yaml"));
    await mkdir(join(root, ".fenrir/config.yaml"));
    const config = await readRoleConfig(root, new Map());
    expect(config.status).toBe("invalid");
    expect(config.path).toBe(".fenrir/config.yaml");
    expect(config.error).toBeTruthy();
    expect(config.host).toBeNull();
  });
});

describe("message route", () => {
  it("serves one side of a known attempt and nothing else in messages/", async () => {
    await mkdir(join(root, ".fenrir/runs/r1/messages"));
    await writeFile(join(root, ".fenrir/runs/r1/messages/a.txt"), "Whole");
    const id = { source: "cli", agent: "agent-a", attempt: 1 } as const;
    await appendEvent(root, "r1", {
      ...id,
      type: "agent.exited",
      status: "succeeded",
      exit_code: 0,
      recovered: false,
      reply: { file: "a.txt", excerpt: "W", chars: 5 },
    });
    await start();
    const path = "/api/runs/r1/message?agent=agent-a&attempt=1";
    const reply = await get(`${path}&side=reply`);
    expect(reply.status).toBe(200);
    expect(JSON.parse(reply.body)).toMatchObject({ text: "Whole" });
    expect((await get(`${path}&side=sent`)).status).toBe(404);
    expect((await get(`${path}&side=other`)).status).toBe(400);
    expect((await get(`${path}&side=reply`, { host: "evil" })).status).toBe(
      403,
    );
    expect(
      (await get("/api/runs/r1/message?agent=..%2Fx&attempt=1&side=reply"))
        .status,
    ).toBe(400);
    const file = encodeURIComponent(".fenrir/runs/r1/messages/a.txt");
    expect((await get(`/api/runs/r1/file?path=${file}`)).status).toBe(403);
  });
});

afterEach(async () => {
  await board?.close();
  board = undefined;
  await rm(root, { recursive: true, force: true, maxRetries: 20 });
});

afterAll(async () => template.dispose());

async function start(
  extra: {
    port?: number;
    strictPort?: boolean;
    keepaliveMs?: number;
    tracker?: TrackerSource | null;
    trackerPollMs?: number;
    pollMs?: number;
  } = {},
) {
  board = await startBoardServer({
    root,
    port: 0,
    strictPort: true,
    pollMs: within(0.005),
    ...extra,
  });
  return board;
}

function get(path: string, options: { method?: string; host?: string } = {}) {
  const server = board as BoardServer;
  return new Promise<{
    status: number;
    headers: Record<string, unknown>;
    body: string;
  }>((resolve, reject) => {
    const req = request(
      {
        host: "127.0.0.1",
        port: server.port,
        path,
        method: options.method ?? "GET",
        headers: { Host: options.host ?? `127.0.0.1:${server.port}` },
        timeout: within(0.3),
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          body += chunk;
        });
        res.on("end", () =>
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body }),
        );
      },
    );
    req.on("timeout", () => req.destroy(new Error("request timed out")));
    req.on("error", reject);
    req.end();
  });
}

/** Reads SSE events until `predicate` matches one, or the wait runs out. */
function events(
  path: string,
  predicate: (name: string, data: string) => boolean,
  signal?: AbortSignal,
) {
  const server = board as BoardServer;
  return new Promise<{ name: string; data: string }[]>((resolve, reject) => {
    const seen: { name: string; data: string }[] = [];
    const req = request(
      {
        host: "127.0.0.1",
        port: server.port,
        path,
        headers: { Host: `127.0.0.1:${server.port}` },
      },
      (res) => {
        let buffer = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          buffer += chunk;
          for (;;) {
            const end = buffer.indexOf("\n\n");
            if (end < 0) break;
            const block = buffer.slice(0, end);
            buffer = buffer.slice(end + 2);
            const name = /^event: (.*)$/m.exec(block)?.[1];
            const data = /^data: (.*)$/m.exec(block)?.[1];
            if (!name || data === undefined) continue;
            seen.push({ name, data });
            if (predicate(name, data)) {
              clearTimeout(timer);
              req.destroy();
              resolve(seen);
            }
          }
        });
      },
    );
    const timer = setTimeout(() => {
      req.destroy();
      reject(
        new Error(
          `no matching event; saw ${seen.map((e) => e.name).join(", ")}`,
        ),
      );
    }, within(0.5));
    const abort = () => {
      clearTimeout(timer);
      req.destroy();
      resolve(seen);
    };
    signal?.addEventListener("abort", abort, { once: true });
    req.on("error", (error) => {
      if (!req.destroyed) reject(error);
    });
    req.end();
  });
}

/** A model write as the page sends it; `headers` overrides or removes (null) the page's headers. */
function patch(
  path: string,
  body: string,
  headers: Record<string, string | null> = {},
) {
  const server = board as BoardServer;
  const all: Record<string, string> = {};
  for (const [key, value] of Object.entries({
    Host: `127.0.0.1:${server.port}`,
    Origin: `http://127.0.0.1:${server.port}`,
    "Content-Type": "application/json",
    "X-Fenrir-Token": token,
    ...headers,
  }))
    if (value !== null) all[key] = value;
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = request(
      {
        host: "127.0.0.1",
        port: server.port,
        path,
        method: "PATCH",
        headers: all,
        timeout: within(0.3),
      },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          text += chunk;
        });
        res.on("end", () =>
          resolve({ status: res.statusCode ?? 0, body: text }),
        );
      },
    );
    req.on("timeout", () => req.destroy(new Error("request timed out")));
    req.on("error", reject);
    req.end(body);
  });
}

let token = "";
/** Starts the board and reads the token and revision the page would use. */
async function startWritable() {
  await start();
  token =
    /<meta name="fenrir-write-token" content="([0-9a-f]+)">/.exec(
      (await get("/")).body,
    )?.[1] ?? "";
  return revision();
}
async function revision(): Promise<string> {
  const overview = JSON.parse(
    (await get("/api/overview")).body,
  ) as BoardOverview;
  return overview.roles_config.revision ?? "";
}

async function listing(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true, recursive: true });
  return Promise.all(
    entries.map(async (entry) => {
      const path = join(entry.parentPath, entry.name);
      return `${path} ${(await stat(path)).mtimeMs}`;
    }),
  ).then((lines) => lines.sort());
}

/** A fictitious issue for spec fixtures. */
function blocker(
  number: number,
  state: "OPEN" | "CLOSED",
): RawIssue["blockedBy"][number] {
  return {
    number,
    state,
    url: `https://github.com/acme/garden/issues/${number}`,
  };
}

function issue(number: number, extra: Partial<RawIssue> = {}): RawIssue {
  return {
    number,
    title: `Garden task ${number}`,
    state: "OPEN",
    stateReason: null,
    url: `https://github.com/acme/garden/issues/${number}`,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-02T00:00:00.000Z",
    closedAt: null,
    labels: [],
    assignees: [],
    blockedBy: [],
    prs: [],
    subIssuesSummary: { total: 0, completed: 0 },
    subIssues: [],
    ...extra,
  };
}

/** A tracker that counts its polls and serves one spec. */
function fakeTracker() {
  const spec = buildSpecDetail(
    issue(7, {
      subIssuesSummary: { total: 2, completed: 1 },
      subIssues: [
        issue(8, { state: "CLOSED", closedAt: "2026-01-03T00:00:00.000Z" }),
        issue(9, { blockedBy: [blocker(8, "CLOSED")] }),
      ],
    }),
    new Map(),
  );
  const tracker = {
    polls: 0,
    poll: async (): Promise<TrackerSnapshot> => {
      tracker.polls += 1;
      return {
        status: {
          state: "ok",
          repo: "acme/garden",
          synced_at: "2026-01-04T00:00:00.000Z",
          error: null,
        },
        specs: [spec.spec],
        loose: [],
        issues: [],
        details: new Map([[7, spec]]),
      };
    },
  };
  return tracker;
}

describe("board specs", () => {
  it("polls the tracker only while a page is connected", async () => {
    const tracker = fakeTracker();
    await start({ tracker, trackerPollMs: within(0.02) });
    await sleep(within(0.05));
    expect(tracker.polls).toBe(0);
    const overview = JSON.parse((await get("/api/overview")).body);
    expect(overview.tracker.state).toBe("loading");
    expect(overview.specs).toEqual([]);
    const seen = await events("/api/events?spec=7", (name) => name === "spec");
    expect(tracker.polls).toBeGreaterThan(0);
    const synced = seen.filter((e) => e.name === "overview").at(-1);
    expect(JSON.parse(synced?.data ?? "{}").specs[0].number).toBe(7);
    const detail = JSON.parse(seen.at(-1)?.data ?? "{}");
    expect(detail.spec.number).toBe(7);
    expect(detail.tasks.map((t: { id: string }) => t.id)).toEqual(["#9", "#8"]);
    // The stream above is closed: polling stops once the last page leaves.
    await sleep(within(0.05));
    const settled = tracker.polls;
    await sleep(within(0.1));
    expect(tracker.polls).toBe(settled);
  });

  it("serves a spec detail and rejects bad spec requests", async () => {
    await start({ tracker: fakeTracker(), trackerPollMs: within(0.02) });
    await events("/api/events?spec=7", (name) => name === "spec");
    const detail = await get("/api/specs/7");
    expect(detail.status).toBe(200);
    expect(JSON.parse(detail.body).spec.title).toBe("Garden task 7");
    expect((await get("/api/specs/8")).status).toBe(404);
    expect((await get("/api/specs/0")).status).toBe(400);
    expect((await get("/api/specs/x")).status).toBe(400);
    expect((await get("/api/events?run=r1&spec=7")).status).toBe(400);
    expect((await get("/api/events?spec=-1")).status).toBe(400);
  });

  it("stops polling a project without a GitHub remote", async () => {
    const tracker = {
      polls: 0,
      poll: async (): Promise<TrackerSnapshot> => {
        tracker.polls += 1;
        return {
          status: {
            state: "not-github",
            repo: null,
            synced_at: null,
            error: null,
          },
          specs: [],
          loose: [],
          issues: [],
          details: new Map(),
        };
      },
    };
    await start({ tracker, trackerPollMs: within(0.01) });
    const controller = new AbortController();
    const stream = events("/api/events?run=r1", () => false, controller.signal);
    try {
      await sleep(within(0.15));
      expect(tracker.polls).toBe(1);
    } finally {
      controller.abort();
      await stream;
    }
  });

  it("keeps runs working without a tracker", async () => {
    await start({ tracker: null });
    const seen = await events("/api/events?run=r1", (name) => name === "run");
    const overview = JSON.parse(seen[0]?.data ?? "{}");
    expect(overview.runs.map((r: { id: string }) => r.id)).toEqual(["r1"]);
    expect(overview.specs).toEqual([]);
  });
});

describe("board model write", () => {
  const config = () => readFile(join(root, ".fenrir/config.yaml"), "utf8");
  const path = "/api/config/roles/worker/model";

  it("embeds a token in the live page and none in a snapshot", async () => {
    await startWritable();
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    const { renderBoardPage } = await import("../src/board/page.js");
    const overview = JSON.parse((await get("/api/overview")).body);
    expect(
      renderBoardPage({
        writeToken: token,
        snapshot: { overview, runs: {}, specs: {} },
      }),
    ).not.toContain('<meta name="fenrir-write-token"');
  });

  it("sets and clears a role's model, and tells open pages", async () => {
    const rev = await startWritable();
    const seen = events(
      "/api/events",
      (name, data) => name === "overview" && data.includes('"model":"model-x"'),
    );
    const set = await patch(
      path,
      JSON.stringify({ model: "model-x", revision: rev }),
    );
    expect(set.status).toBe(200);
    expect(JSON.parse(set.body).roles_config.roles[0]).toMatchObject({
      name: "worker",
      model: "model-x",
    });
    expect(await config()).toContain("model: model-x");
    await seen;

    const clear = await patch(
      path,
      JSON.stringify({ model: null, revision: await revision() }),
    );
    expect(clear.status).toBe(200);
    expect(await config()).not.toContain("model:");
  });

  it("refuses every request that is not the page's own, and changes nothing", async () => {
    const rev = await startWritable();
    const before = await config();
    const body = JSON.stringify({ model: "model-x", revision: rev });
    const cases: [number, Promise<{ status: number }>][] = [
      [403, patch(path, body, { Origin: null })],
      [403, patch(path, body, { Origin: "http://evil.example" })],
      [403, patch(path, body, { "X-Fenrir-Token": null })],
      [403, patch(path, body, { "X-Fenrir-Token": "0".repeat(64) })],
      [403, patch(path, body, { Host: "evil.example:80" })],
      [415, patch(path, body, { "Content-Type": "text/plain" })],
      [
        413,
        patch(path, JSON.stringify({ model: "m".repeat(5000), revision: rev })),
      ],
      [400, patch(path, "{not json")],
      [400, patch(path, JSON.stringify({ model: 1, revision: rev }))],
      [400, patch("/api/config/roles/%E0%A4%A/model", body)],
      [404, patch("/api/config/roles/nobody/model", body)],
      [404, patch("/api/config/roles/toString/model", body)],
      [422, patch(path, JSON.stringify({ model: "-m", revision: rev }))],
      [
        409,
        patch(
          path,
          JSON.stringify({ model: "model-x", revision: "0".repeat(64) }),
        ),
      ],
      [405, patch("/api/overview", body)],
    ];
    for (const [status, response] of cases)
      expect((await response).status).toBe(status);
    expect(await config()).toBe(before);
    // The board still answers after every refusal.
    expect((await get("/api/overview")).status).toBe(200);
  });

  it("returns the file as it is now on a conflict, and shows hand edits to open pages", async () => {
    const rev = await startWritable();
    const seen = events(
      "/api/events",
      (name, data) => name === "overview" && data.includes('"model":"by-hand"'),
    );
    await writeFile(
      join(root, ".fenrir/config.yaml"),
      (await config()).replace(
        "kind: codex",
        "kind: codex\n    model: by-hand",
      ),
    );
    await seen;
    const conflict = await patch(
      path,
      JSON.stringify({ model: "model-x", revision: rev }),
    );
    expect(conflict.status).toBe(409);
    expect(JSON.parse(conflict.body).roles_config.roles[0].model).toBe(
      "by-hand",
    );
  });

  it("tells every open page about a conflict, even before the next poll", async () => {
    // A poll interval far longer than the test: only the write itself can push.
    await start({ pollMs: within(0.9) });
    token =
      /<meta name="fenrir-write-token" content="([0-9a-f]+)">/.exec(
        (await get("/")).body,
      )?.[1] ?? "";
    const rev = await revision();
    await writeFile(
      join(root, ".fenrir/config.yaml"),
      (await config()).replace(
        "kind: codex",
        "kind: codex\n    model: by-hand",
      ),
    );
    const seen = events(
      "/api/events",
      (name, data) => name === "overview" && data.includes('"model":"by-hand"'),
    );
    const conflict = await patch(
      path,
      JSON.stringify({ model: "model-x", revision: rev }),
    );
    expect(conflict.status).toBe(409);
    await seen;
  });

  it("writes a trimmed name, and shows an alias bomb as an invalid file", async () => {
    const rev = await startWritable();
    await patch(path, JSON.stringify({ model: "  model-x  ", revision: rev }));
    expect(await config()).toContain("    model: model-x\n");
    await board?.close();
    board = undefined;
    await writeFile(
      join(root, ".fenrir/config.yaml"),
      `${await config()}a: &a [x, x, x, x, x, x, x, x, x, x]
b: &b [*a, *a, *a, *a, *a, *a, *a, *a, *a, *a]
c: &c [*b, *b, *b, *b, *b, *b, *b, *b, *b, *b]
d: [*c, *c, *c, *c, *c, *c, *c, *c, *c, *c]
`,
    );
    await startWritable();
    const overview = JSON.parse((await get("/api/overview")).body);
    expect(overview.roles_config.status).toBe("invalid");
  });

  it("writes only the config file: no run state and no state lock", async () => {
    const rev = await startWritable();
    const runs = await listing(join(root, ".fenrir/runs"));
    await patch(path, JSON.stringify({ model: "model-x", revision: rev }));
    await board?.close();
    board = undefined;
    expect(await listing(join(root, ".fenrir/runs"))).toEqual(runs);
  });
});

describe("board state", () => {
  it("never reads a run's new events twice when polls overlap", async () => {
    const state = new BoardState(root, () => undefined);
    await state.poll();
    for (let n = 0; n < 20; n++)
      await taskAdd(
        `more-${n}`,
        { run: "r1", title: "More", owner: "host" },
        root,
      );
    await Promise.all([state.poll(), state.poll(), state.poll()]);
    const lines = (await readFile(eventsFile(root, "r1"), "utf8"))
      .split("\n")
      .filter(Boolean).length;
    expect(JSON.parse(state.json("r1") ?? "{}").event_count).toBe(lines);
  });

  it("gives each run's event log for replay, without run.json", async () => {
    const state = new BoardState(root, () => undefined);
    await state.poll();
    const log = state.replayLog("r1");
    expect(log).toMatchObject({ id: "r1", run: null });
    expect(log?.events.map((event) => event.type)).toEqual([
      "phase.marked",
      "task.added",
    ]);
    expect(state.replayLog("missing")).toBeNull();
  });
});

describe("board server", () => {
  it("serves tracking cards in six columns through the overview endpoint", async () => {
    await start({ tracker: fakeTracker(), trackerPollMs: within(0.02) });
    await events("/api/events?spec=7", (name) => name === "spec");
    const response = await get("/api/overview");
    expect(response.status).toBe(200);
    const overview: BoardOverview = JSON.parse(response.body);
    expect(overview.tracking).toMatchObject({
      counts: { todo: 1, in_progress: 1, waiting: 0, done: 0 },
      columns: {
        todo: [{ key: "spec:7", run: null }],
        plan: [{ key: "run:r1", spec: null }],
        build: [],
        review: [],
        ship: [],
        done: [],
      },
    });
    expect(Object.keys(overview.tracking.columns)).toEqual([
      "todo",
      "plan",
      "build",
      "review",
      "ship",
      "done",
    ]);
  });

  it("serves the page with a strict policy and the run data as JSON", async () => {
    await start();
    const page = await get("/");
    expect(page.status).toBe(200);
    expect(page.headers["content-security-policy"]).toBe(
      "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    );
    expect(page.headers["content-security-policy"]).toBe(boardCsp("live"));
    expect(page.body).not.toContain('http-equiv="Content-Security-Policy"');
    expect(page.headers["x-content-type-options"]).toBe("nosniff");
    expect(page.headers["content-type"]).toBe("text/html; charset=utf-8");
    expect(page.headers["referrer-policy"]).toBe("no-referrer");
    expect(page.headers["cache-control"]).toBe("no-store");
    expect(page.body).toContain("<title>fenrir board</title>");
    const overview = JSON.parse((await get("/api/overview")).body);
    expect(overview.runs.map((run: { id: string }) => run.id)).toEqual(["r1"]);
    const detail = JSON.parse((await get("/api/runs/r1")).body);
    expect(detail.tasks[0]).toMatchObject({
      id: "t1",
      title: "First <b>task</b>",
      verdict: null,
      verdict_at: null,
      sent_back_by: null,
      created_at: expect.any(String),
      order: 0,
    });
    expect(detail.reworks).toEqual([]);
    expect(detail.event_count).toBe(2);
    const early = JSON.parse((await get("/api/runs/r1?until=1")).body);
    expect(early.tasks).toEqual([]);
    expect(early.as_of).not.toBeNull();
  });

  it("serves verdicts and send-backs with replay steps numbered after malformed lines are skipped", async () => {
    await taskAdd(
      "review",
      { run: "r1", title: "Review", owner: "host" },
      root,
    );
    await appendFile(eventsFile(root, "r1"), 'not json\n{"foreign":true}\n');
    await taskSet(
      "review",
      "done",
      { run: "r1", verdict: "needs_changes", note: "Fix it" },
      root,
    );
    await taskSet(
      "t1",
      "rework",
      { run: "r1", by: "review", note: "why" },
      root,
    );
    await appendEvent(root, "r1", {
      source: "cli",
      type: "agent.dispatched",
      agent: "builder",
      attempt: 1,
      role: "worker",
      kind: "codex",
      branch: "feat/example",
      task: "t1",
      resumed: false,
    });
    await appendEvent(root, "r1", {
      source: "agent",
      type: "agent.activity",
      agent: "builder",
      attempt: 1,
      kind: "command",
      summary: "Check",
    });
    await appendEvent(root, "r1", {
      source: "cli",
      type: "agent.exited",
      agent: "builder",
      attempt: 1,
      status: "succeeded",
      exit_code: 0,
      recovered: false,
    });
    await start();
    const detail: RunDetail = JSON.parse((await get("/api/runs/r1")).body);
    expect(detail.event_count).toBe(8);
    expect(detail.tasks.find((task) => task.id === "review")).toMatchObject({
      verdict: "needs_changes",
      verdict_at: detail.flow_steps[3]?.at,
      order: 1,
    });
    expect(detail.tasks.find((task) => task.id === "t1")?.sent_back_by).toBe(
      "review",
    );
    expect(detail.reworks).toEqual([
      {
        index: 5,
        at: detail.flow_steps[4]?.at,
        from: "review",
        to: "t1",
        note: "why",
      },
    ]);
    expect(detail.flow_steps.map((step) => step.index)).toEqual([
      1, 2, 3, 4, 5, 6, 8,
    ]);
    expect(detail.flow_steps.at(-1)).toMatchObject({
      type: "agent.exited",
      task: "t1",
      kind: "codex",
      status: "succeeded",
    });
    for (const step of detail.flow_steps) {
      const replay: RunDetail = JSON.parse(
        (await get(`/api/runs/r1?until=${step.index}`)).body,
      );
      expect(replay.as_of).toBe(step.at);
      expect(replay.flow_steps).toEqual(detail.flow_steps);
    }
    const early: RunDetail = JSON.parse(
      (await get("/api/runs/r1?until=3")).body,
    );
    expect(early.reworks).toEqual([]);
    expect(
      early.tasks.find((task) => task.id === "review")?.verdict,
    ).toBeNull();
    expect(
      early.tasks.find((task) => task.id === "t1")?.sent_back_by,
    ).toBeNull();
  });

  it.each([
    ["/api/runs/r1?until=x", 400],
    ["/api/runs/r1?until=-1", 400],
    ["/api/runs/..%2Fr1", 400],
    ["/api/runs/missing", 404],
    ["/nothing", 404],
    ["/api/runs/r1/file", 400],
  ])("answers %s with %i", async (path, status) => {
    await start();
    expect((await get(path)).status).toBe(status);
  });

  it("rejects writes and foreign Host headers", async () => {
    await start();
    expect((await get("/", { method: "POST" })).status).toBe(405);
    expect(
      (await get("/api/overview", { host: "evil.example:80" })).status,
    ).toBe(403);
    expect((await get("/", { host: `localhost:${board?.port}` })).status).toBe(
      200,
    );
  });

  it("serves listed run files and refuses everything else", async () => {
    await start();
    const plan = await get("/api/runs/r1/file?path=.fenrir/runs/r1/plan.md");
    expect(plan.status).toBe(200);
    expect(JSON.parse(plan.body)).toMatchObject({
      content: "# Plan\n",
      truncated: false,
    });
    for (const path of [
      ".fenrir/runs/r1/logs/agent.log",
      ".fenrir/runs/r1/events.jsonl",
      "../outside.md",
      ".fenrir/config.yaml",
    ]) {
      expect(
        (await get(`/api/runs/r1/file?path=${encodeURIComponent(path)}`))
          .status,
      ).toBe(403);
    }
  });

  it("pushes overview and run updates over SSE when the log changes", async () => {
    await start();
    const first = await events("/api/events?run=r1", (name) => name === "run");
    expect(first.map((e) => e.name)).toEqual(["overview", "run"]);
    const update = events(
      "/api/events?run=r1",
      (name, data) => name === "run" && data.includes('"status":"done"'),
    );
    await taskSet("t1", "done", { run: "r1" }, root);
    const seen = await update;
    expect(JSON.parse(seen.at(-1)?.data ?? "{}").summary.counts.done).toBe(1);
  });

  it("never writes under .fenrir and never takes the state lock", async () => {
    const before = await listing(join(root, ".fenrir"));
    await start();
    await get("/api/overview");
    await get("/api/runs/r1");
    await events("/api/events?run=r1", (name) => name === "run");
    await board?.close();
    board = undefined;
    expect(await listing(join(root, ".fenrir"))).toEqual(before);
  });

  it("falls back to a free port unless the port is strict", async () => {
    const blocker = createServer();
    await new Promise<void>((resolve) =>
      blocker.listen(0, "127.0.0.1", resolve),
    );
    const taken = (blocker.address() as AddressInfo).port;
    try {
      await expect(
        start({ port: taken, strictPort: true }),
      ).rejects.toMatchObject({ code: "EADDRINUSE" });
      const server = await start({ port: taken, strictPort: false });
      expect(server.port).not.toBe(taken);
      expect(server.url).toBe(`http://127.0.0.1:${server.port}/`);
    } finally {
      await new Promise<void>((resolve) => blocker.close(() => resolve()));
    }
  });

  it("answers HEAD on the event stream with headers only", async () => {
    await start();
    const head = await get("/api/events?run=r1", { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.headers["content-type"]).toContain("text/event-stream");
    expect(head.body).toBe("");
    expect((await get("/api/events?run=..", { method: "HEAD" })).status).toBe(
      400,
    );
  });

  it("keeps serving after a client vanishes mid-stream", async () => {
    await start({ keepaliveMs: within(0.005) });
    const server = board as BoardServer;
    const socket = connect(server.port, "127.0.0.1");
    socket.write(
      `GET /api/events?run=r1 HTTP/1.1\r\nHost: 127.0.0.1:${server.port}\r\n\r\n`,
    );
    await new Promise((resolve) => socket.once("data", resolve));
    socket.destroy();
    // Several keepalive rounds and a log change while the client is gone.
    await taskSet("t1", "done", { run: "r1" }, root);
    await sleep(within(0.05));
    expect((await get("/api/overview")).status).toBe(200);
  });

  it("names the project after its directory, also without runs", async () => {
    await rm(join(root, ".fenrir"), { recursive: true });
    await start();
    expect(JSON.parse((await get("/api/overview")).body).project).toBe(
      basename(root),
    );
  });

  it("rejects a malformed request target without crashing", async () => {
    await start();
    const server = board as BoardServer;
    const status = await new Promise<string>((resolve, reject) => {
      const socket = connect(server.port, "127.0.0.1");
      let reply = "";
      socket.on("data", (chunk) => {
        reply += chunk.toString();
      });
      socket.on("end", () => resolve(reply.split("\r\n")[0] ?? ""));
      socket.on("error", reject);
      socket.write(
        `GET http://[invalid HTTP/1.1\r\nHost: 127.0.0.1:${server.port}\r\nConnection: close\r\n\r\n`,
      );
    });
    expect(status).toMatch(/^HTTP\/1\.1 400/);
    expect((await get("/api/overview")).status).toBe(200);
  });

  it("shows an empty project without creating .fenrir", async () => {
    await rm(join(root, ".fenrir"), { recursive: true });
    await start();
    expect(JSON.parse((await get("/api/overview")).body).runs).toEqual([]);
    await expect(stat(join(root, ".fenrir"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });
});
