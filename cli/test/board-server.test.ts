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
  vi,
} from "vitest";
import { parse, stringify } from "yaml";
import * as agy from "../src/adapters/agy.js";
import * as boardConfig from "../src/board/config.js";
import { readRoleConfig } from "../src/board/config.js";
import { collectBoardSnapshot } from "../src/board/export.js";
import { GitHubTracker, type TrackerSnapshot } from "../src/board/github.js";
import { boardCsp } from "../src/board/page.js";
import {
  type BoardServer,
  type BoardServerOptions,
  BoardState,
  startBoardServer,
} from "../src/board/server.js";
import { buildSpecDetail, type RawIssue } from "../src/board/tickets.js";
import type { BoardOverview, RunDetail } from "../src/board/types.js";
import { mark, taskAdd, taskSet } from "../src/commands/task.js";
import { loadConfig } from "../src/config/index.js";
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
  vi.stubEnv("FENRIR_HOMES_FILE", join(root, "homes.yaml"));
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
  it("reloads local homes on a tick without an overview request, preserving unknown configured names", async () => {
    const file = join(root, "homes.yaml");
    const configFile = join(root, ".fenrir/config.yaml");
    const config = parse(await readFile(configFile, "utf8"));
    config.roles.worker.home = "missing";
    config.host = { kind: "claude", launch_args: [] };
    await writeFile(configFile, stringify(config));
    await writeFile(
      file,
      stringify({
        codex: { second: join(root, "second"), first: join(root, "first") },
        claude: { work: join(root, "work") },
      }),
    );
    await start();
    const read = async () =>
      (JSON.parse((await get("/api/overview")).body) as BoardOverview)
        .roles_config;
    const afterTick = async (homes: string[]) => {
      const seen = await events("/api/events", (name, data) => {
        if (name !== "overview") return false;
        const overview = JSON.parse(data) as BoardOverview;
        return (
          JSON.stringify(overview.roles_config.roles[0]?.homes) ===
          JSON.stringify(homes)
        );
      });
      return (JSON.parse(seen.at(-1)?.data ?? "{}") as BoardOverview)
        .roles_config;
    };
    const initial = await read();
    expect(initial.roles[0]).toMatchObject({
      home: "missing",
      homes: ["second", "first"],
    });
    expect(initial.host).toMatchObject({ home: null, homes: [] });
    await writeFile(
      file,
      stringify({ codex: { updated: join(root, "updated") } }),
    );
    expect((await afterTick(["updated"])).roles[0]?.homes).toEqual(["updated"]);
    await writeFile(
      file,
      `codex:\n  '20': ${JSON.stringify(root)}\n  '3': ${JSON.stringify(root)}\n`,
    );
    expect((await afterTick(["20", "3"])).roles[0]?.homes).toEqual(["20", "3"]);
    await writeFile(file, "codex: [");
    expect((await afterTick([])).roles[0]).toMatchObject({
      home: "missing",
      homes: [],
    });
    await rm(file);
    expect((await read()).roles[0]).toMatchObject({
      home: "missing",
      homes: [],
    });
  });

  it("serves the kept overview after a tick fails without polling for each request", async () => {
    const onWarning = vi.fn();
    await start({ onWarning });
    const kept = await get("/api/overview");
    const poll = vi
      .spyOn(BoardState.prototype, "poll")
      .mockRejectedValue(new Error("Transient read failure."));
    await vi.waitFor(
      () =>
        expect(onWarning).toHaveBeenCalledWith(
          expect.stringContaining("Transient read failure"),
        ),
      {
        timeout: within(0.2),
        interval: within(0.001),
      },
    );
    // Request reads are served even while every disk refresh is failing.
    const response = await get("/api/overview");
    expect(response.status).toBe(200);
    expect(response.body).toBe(kept.body);
    poll.mockRestore();
  });

  it("serves overview requests without starting a disk poll", async () => {
    await start({ pollMs: within(0.9) });
    const poll = vi
      .spyOn(BoardState.prototype, "poll")
      .mockRejectedValue(new Error("A request must not poll."));
    expect((await get("/api/overview")).status).toBe(200);
    expect(poll).not.toHaveBeenCalled();
  });

  it("accepts role homes, clears blank or null, rejects unknown homes and refuses home on host", async () => {
    await writeFile(
      join(root, "homes.yaml"),
      stringify({ codex: { work: join(root, "account") } }),
    );
    await startWritable();
    const save = async (home: unknown, route = "/api/config/roles/worker") =>
      patch(route, JSON.stringify({ home, revision: await revision() }));
    for (const clear of [null, "   "]) {
      expect((await save("work")).status).toBe(200);
      expect((await readRoleConfig(root, new Map())).roles[0]?.home).toBe(
        "work",
      );
      const changed = await patch(
        "/api/config/roles/worker",
        JSON.stringify({ model: "model-x", revision: await revision() }),
      );
      expect(changed.status).toBe(200);
      expect((await readRoleConfig(root, new Map())).roles[0]?.home).toBe(
        "work",
      );
      expect((await save(clear)).status).toBe(200);
      expect(
        parse(await readFile(join(root, ".fenrir/config.yaml"), "utf8")).roles
          .worker,
      ).not.toHaveProperty("home");
    }
    const unknown = await save("unknown");
    expect(unknown.status).toBe(422);
    expect(JSON.parse(unknown.body).code).toBe("unknownHome");
    expect((await save(1)).status).toBe(400);
    expect((await save("work", "/api/config/host")).status).toBe(400);
    expect((await save(null, "/api/config/host")).status).toBe(400);
    const file = join(root, ".fenrir/config.yaml");
    const config = parse(await readFile(file, "utf8"));
    config.roles.worker.kind = "agy";
    const before = await revision();
    await writeFile(file, stringify(config));
    await vi.waitFor(async () => expect(await revision()).not.toBe(before), {
      timeout: within(0.2),
      interval: within(0.001),
    });
    expect((await readRoleConfig(root, new Map())).roles[0]?.homes).toEqual([]);
    expect((await save("work")).status).toBe(422);
  });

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
      home: null,
      homes: [],
      name: "host",
      kind: "claude",
      model: "host-model",
      effort: "high",
      efforts: EFFORT_LEVELS.claude,
      candidates: [],
      listed: [],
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

  it.each([
    { field: "model", lock: "locked_by_launch_args" },
    { field: "effort", lock: "effort_locked_by_launch_args" },
  ] as const)(
    "shows missing and empty $field argument values as null and locked for roles and host",
    async ({ field, lock }) => {
      for (const launch_args of [
        [`--${field}`],
        [`--${field}`, ""],
        [`--${field}=`],
      ]) {
        await writeFile(
          join(root, ".fenrir/config.yaml"),
          stringify({
            roles: Object.fromEntries(
              ["claude", "codex", "agy"].map((kind) => [
                kind,
                { kind, packet: "worker", launch_args },
              ]),
            ),
            host: { kind: "claude", launch_args },
            plan_partner: "codex",
            review: { role: "claude", max_cycles: 1 },
          }),
        );
        const config = await readRoleConfig(root, new Map());
        expect(config.status).toBe("ok");
        expect(config.roles).toHaveLength(3);
        for (const entry of [...config.roles, config.host])
          expect(entry).toMatchObject({
            model: null,
            effort: null,
            locked_by_launch_args: false,
            effort_locked_by_launch_args: false,
            [lock]: true,
          });
      }
    },
  );

  it("shows an empty quoted Codex effort override as null and locked", async () => {
    await writeFile(
      join(root, ".fenrir/config.yaml"),
      stringify({
        roles: {
          worker: {
            kind: "codex",
            packet: "worker",
            launch_args: ["-c", 'model_reasoning_effort=""'],
          },
        },
        plan_partner: "worker",
        review: { role: "worker", max_cycles: 1 },
      }),
    );
    const config = await readRoleConfig(root, new Map());
    expect(config.status).toBe("ok");
    expect(config.roles[0]).toMatchObject({
      effort: null,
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
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true, maxRetries: 20 });
});

afterAll(async () => template.dispose());

async function start(extra: Partial<BoardServerOptions> = {}) {
  board = await startBoardServer({
    root,
    port: 0,
    strictPort: true,
    pollMs: within(0.005),
    listModels: null,
    tracker: null,
    ...extra,
  });
  return board;
}

describe("board vendor model lists", () => {
  async function configure(command = "agy") {
    await writeFile(
      join(root, ".fenrir/config.yaml"),
      stringify({
        agents: {
          agy: { command, models: ["configured", "configured"] },
          codex: { command: "unused-codex" },
          claude: { command: "unused-claude" },
        },
        roles: {
          planner: { kind: "agy", packet: "plan-partner" },
          designer: { kind: "agy", packet: "worker" },
          worker: { kind: "codex", packet: "worker" },
          reviewer: { kind: "claude", packet: "reviewer" },
        },
        plan_partner: "planner",
        review: { role: "reviewer", max_cycles: 1 },
      }),
    );
  }

  const overview = async (): Promise<BoardOverview> =>
    JSON.parse((await get("/api/overview")).body);

  it("keeps candidate, listed and used groups disjoint in their original order", async () => {
    await configure();
    const config = await readRoleConfig(
      root,
      new Map([
        ["agy", ["listed-b", "used-b", "configured", "used-a", "used-b"]],
      ]),
      (kind) =>
        kind === "agy"
          ? ["listed-b", "configured", "listed-a", "listed-b"]
          : [],
    );
    expect(config.roles[0]).toMatchObject({
      candidates: ["configured"],
      listed: ["listed-b", "listed-a"],
      used: ["used-b", "used-a"],
    });
    expect(config.roles.find((role) => role.kind === "codex")?.listed).toEqual(
      [],
    );
  });

  it("answers overview and starts while a vendor never finishes", async () => {
    await configure();
    const listModels = vi.fn(() => new Promise<string[]>(() => {}));
    await start({ listModels });
    expect((await get("/api/overview")).status).toBe(200);
    expect((await overview()).roles_config.roles[0]?.listed).toEqual([]);
    expect(listModels).toHaveBeenCalledExactlyOnceWith("agy", "agy");
  });

  it.each(["none", "before", "after"] as const)(
    "pushes the completed list to an open page without waiting for a poll (tracker push: %s)",
    async (trackerPush) => {
      await configure();
      let finish: (models: string[]) => void = () => {};
      let finishTracker: () => void = () => {};
      const trackerResult = new Promise<TrackerSnapshot>((resolve) => {
        finishTracker = () =>
          resolve({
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
          });
      });
      const pollMs = within(0.9);
      await start({
        pollMs,
        tracker: trackerPush === "none" ? null : { poll: () => trackerResult },
        listModels: () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      });
      const started = performance.now();
      const seen = await events("/api/events", (name, data) => {
        if (name !== "overview") return false;
        const snapshot = JSON.parse(data) as BoardOverview;
        const trackerPending = snapshot.tracker.state === "loading";
        if (trackerPush === "before" && trackerPending) {
          finishTracker();
          return false;
        }
        if (snapshot.roles_config.roles[0]?.listed.length === 0) {
          finish(["listed-b", "configured", "listed-a", "listed-b"]);
          return false;
        }
        if (trackerPush === "after" && trackerPending) {
          finishTracker();
          return false;
        }
        return true;
      });
      // The stream's deadline is shorter than the poll interval: a poll cannot deliver the list.
      expect(performance.now() - started).toBeLessThan(pollMs);
      const overviews = seen
        .filter((entry) => entry.name === "overview")
        .map((entry) => JSON.parse(entry.data) as BoardOverview);
      const listIndex = overviews.findIndex(
        (snapshot) => (snapshot.roles_config.roles[0]?.listed.length ?? 0) > 0,
      );
      expect(listIndex).toBeGreaterThan(0);
      expect(overviews[0]?.roles_config.roles[0]?.listed).toEqual([]);
      expect(
        overviews[listIndex]?.roles_config.roles
          .filter((role) => role.kind === "agy")
          .map((role) => role.listed),
      ).toEqual([
        ["listed-b", "listed-a"],
        ["listed-b", "listed-a"],
      ]);
      const trackerIndex = overviews.findIndex(
        (snapshot) => snapshot.tracker.state === "not-github",
      );
      if (trackerPush === "before") {
        expect(trackerIndex).toBeGreaterThan(0);
        expect(trackerIndex).toBeLessThan(listIndex);
      } else if (trackerPush === "after") {
        expect(trackerIndex).toBeGreaterThan(listIndex);
      }
    },
  );

  it("lists once per kind and command, resolves relative paths and ignores stale completions", async () => {
    const firstCommand = join(".", "bin", "first");
    const secondCommand = join(".", "bin", "second");
    await configure(firstCommand);
    let finishFirst: (models: string[]) => void = () => {};
    const listModels = vi.fn((_kind, command: string) =>
      command === join(root, "bin", "first")
        ? new Promise<string[]>((resolve) => {
            finishFirst = resolve;
          })
        : Promise.resolve(["second-model"]),
    );
    await start({ listModels, pollMs: within(0.001) });
    expect(listModels).toHaveBeenCalledExactlyOnceWith(
      "agy",
      join(root, "bin", "first"),
    );
    await sleep(within(0.004));
    expect(listModels).toHaveBeenCalledTimes(1);
    await configure(secondCommand);
    await vi.waitFor(
      async () => {
        expect((await overview()).roles_config.roles[0]?.listed).toEqual([
          "second-model",
        ]);
      },
      { timeout: within(0.3) },
    );
    finishFirst(["stale-model"]);
    await sleep(within(0.004));
    expect((await overview()).roles_config.roles[0]?.listed).toEqual([
      "second-model",
    ]);
    expect(listModels.mock.calls).toEqual([
      ["agy", join(root, "bin", "first")],
      ["agy", join(root, "bin", "second")],
    ]);
  });

  it("uses the adapter by default with the project cwd", async () => {
    await configure("./bin/vendor");
    const listModels = vi.fn(async () => ["adapter-model"]);
    const actual = agy.createAgyAdapter;
    const factory = vi
      .spyOn(agy, "createAgyAdapter")
      .mockImplementation((command) => ({
        ...actual(command),
        listModels,
      }));
    const { listModels: _disabled, ...options } = {
      root,
      port: 0,
      tracker: null,
      listModels: null,
    };
    board = await startBoardServer(options);
    await vi.waitFor(
      async () => {
        expect((await overview()).roles_config.roles[0]?.listed).toEqual([
          "adapter-model",
        ]);
      },
      { timeout: within(0.3) },
    );
    expect(factory).toHaveBeenCalledWith(join(root, "bin", "vendor"));
    expect(listModels).toHaveBeenCalledExactlyOnceWith(root);
  });

  it.each(["unused", "missing", "invalid", "disabled"])(
    "does not list for %s configuration",
    async (mode) => {
      await configure();
      if (mode === "missing") await rm(join(root, ".fenrir/config.yaml"));
      if (mode === "invalid")
        await writeFile(join(root, ".fenrir/config.yaml"), "roles: [");
      if (mode === "unused") {
        const path = join(root, ".fenrir/config.yaml");
        const config = parse(await readFile(path, "utf8"));
        delete config.roles.planner;
        delete config.roles.designer;
        config.plan_partner = "worker";
        await writeFile(path, stringify(config));
      }
      const listModels = vi.fn(async () => ["unexpected"]);
      await start({ listModels: mode === "disabled" ? null : listModels });
      expect((await get("/api/overview")).status).toBe(200);
      expect(listModels).not.toHaveBeenCalled();
    },
  );

  it("warns once on failure and retries no earlier than ten minutes later", async () => {
    await configure();
    let now = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const onWarning = vi.fn();
    const listModels = vi
      .fn()
      .mockRejectedValueOnce(new Error("listing unavailable"))
      .mockResolvedValue(["recovered"]);
    await start({ listModels, onWarning, pollMs: within(0.001) });
    await vi.waitFor(() => expect(onWarning).toHaveBeenCalledTimes(1), {
      timeout: within(0.3),
    });
    expect(onWarning.mock.calls[0]?.[0]).toContain("listing unavailable");
    expect((await overview()).roles_config.roles[0]?.listed).toEqual([]);
    now += 10 * 60_000 - 1;
    await sleep(within(0.004));
    expect(listModels).toHaveBeenCalledTimes(1);
    now += 1;
    await vi.waitFor(
      async () => {
        expect((await overview()).roles_config.roles[0]?.listed).toEqual([
          "recovered",
        ]);
      },
      { timeout: within(0.3) },
    );
    expect(listModels).toHaveBeenCalledTimes(2);
    expect(onWarning).toHaveBeenCalledTimes(1);
  });

  it("catches synchronous listing errors and rejects invalid vendor output", async () => {
    await configure();
    const onWarning = vi.fn();
    await start({
      listModels: () => {
        throw new Error("sync failure");
      },
      onWarning,
    });
    await vi.waitFor(() => expect(onWarning).toHaveBeenCalledTimes(1), {
      timeout: within(0.3),
    });
    expect((await overview()).roles_config.roles[0]?.listed).toEqual([]);
    await board?.close();
    await start({ listModels: async () => ["-invalid"], onWarning });
    await vi.waitFor(() => expect(onWarning).toHaveBeenCalledTimes(2), {
      timeout: within(0.3),
    });
    expect((await overview()).roles_config.roles[0]?.listed).toEqual([]);
  });

  it("starts no vendor CLI for a static export", async () => {
    await configure();
    const factory = vi.spyOn(agy, "createAgyAdapter").mockImplementation(() => {
      throw new Error("Static exports must not start a vendor CLI.");
    });
    const snapshot = await collectBoardSnapshot({ root, tracker: null });
    expect(snapshot.overview.roles_config.roles[0]?.listed).toEqual([]);
    expect(factory).not.toHaveBeenCalled();
  });

  it.each(["resolve", "reject"])(
    "ignores a listing that %ss after close",
    async (outcome) => {
      await configure();
      let finish: () => void = () => {};
      const onWarning = vi.fn();
      await start({
        onWarning,
        listModels: () =>
          new Promise<string[]>((resolve, reject) => {
            finish = () =>
              outcome === "resolve"
                ? resolve(["late"])
                : reject(new Error("late"));
          }),
      });
      await board?.close();
      board = undefined;
      const reads = vi.spyOn(boardConfig, "readRoleConfig");
      finish();
      await sleep(within(0.001));
      expect(reads).not.toHaveBeenCalled();
      expect(onWarning).not.toHaveBeenCalled();
    },
  );
});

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

/** A config write as the page sends it; headers override or remove (null) the page's headers. */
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
async function startWritable(extra: Parameters<typeof start>[0] = {}) {
  await start(extra);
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

  it("keeps runs working without a tracker by default", async () => {
    const poll = vi
      .spyOn(GitHubTracker.prototype, "poll")
      .mockImplementation(fakeTracker().poll);
    await start();
    const seen = await events("/api/events?run=r1", (name) => name === "run");
    const overview = JSON.parse(
      seen.find((event) => event.name === "overview")?.data ?? "{}",
    );
    expect(overview.runs.map((r: { id: string }) => r.id)).toEqual(["r1"]);
    expect(overview.specs).toEqual([]);
    await sleep(within(0.001));
    expect(poll).not.toHaveBeenCalled();
  });
});

describe.each([
  ["role", "/api/config/roles/worker"],
  ["host", "/api/config/host"],
] as const)("board config write: %s", (target, path) => {
  const config = () => readFile(join(root, ".fenrir/config.yaml"), "utf8");
  const configBytes = () => readFile(join(root, ".fenrir/config.yaml"));
  const entry = (overview: BoardOverview) =>
    target === "host"
      ? overview.roles_config.host
      : overview.roles_config.roles[0];
  const handEdited = async () =>
    (await config()).replace(
      target === "host" ? "kind: claude" : "kind: codex",
      target === "host"
        ? "kind: claude\n  model: by-hand"
        : "kind: codex\n    model: by-hand",
    );

  beforeEach(async () => {
    await appendFile(
      join(root, ".fenrir/config.yaml"),
      "host:\n  kind: claude\n  launch_args: []\n",
    );
  });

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

  it("sets and clears a model, and tells open pages", async () => {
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
    expect(entry(JSON.parse(set.body))).toMatchObject({
      name: target === "host" ? "host" : "worker",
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

  it("sets, changes and clears both fields together, and tells open pages", async () => {
    await startWritable({ pollMs: within(0.9) });
    for (const change of [
      { model: "model-x", effort: "high" },
      { model: "model-y", effort: "low" },
      { model: null, effort: null },
    ]) {
      const rev = await revision();
      const pages = Array.from({ length: 2 }, () => {
        let connected = () => {};
        const ready = new Promise<void>((resolve) => {
          connected = resolve;
        });
        const seen = events("/api/events", (name, data) => {
          if (name !== "overview") return false;
          const overview = JSON.parse(data) as BoardOverview;
          if (overview.roles_config.revision === rev) {
            connected();
            return false;
          }
          expect(entry(overview)).toMatchObject(change);
          return true;
        });
        return { ready, seen };
      });
      await Promise.all(pages.map((page) => page.ready));
      const result = await patch(
        path,
        JSON.stringify({ ...change, revision: rev }),
      );
      expect(result.status).toBe(200);
      expect(Object.keys(JSON.parse(result.body))).toEqual(["roles_config"]);
      expect(entry(JSON.parse(result.body))).toMatchObject(change);
      await Promise.all(pages.map((page) => page.seen));
      for (const key of ["model", "effort"] as const) {
        if (change[key] === null)
          expect(await config()).not.toContain(`${key}:`);
        else expect(await config()).toContain(`${key}: ${change[key]}`);
      }
    }
  });

  it("changes each field independently and treats blank strings as null", async () => {
    await startWritable();
    for (const [change, expected] of [
      [{ model: "model-x" }, { model: "model-x", effort: null }],
      [{ effort: "high" }, { model: "model-x", effort: "high" }],
      [{ model: "  " }, { model: null, effort: "high" }],
      [{ effort: "\t\n" }, { model: null, effort: null }],
    ] as const) {
      const result = await patch(
        path,
        JSON.stringify({ ...change, revision: await revision() }),
      );
      expect(result.status).toBe(200);
      expect(entry(JSON.parse(result.body))).toMatchObject(expected);
    }
  });

  it("allows one concurrent write per revision and refuses the other with fresh config", async () => {
    const rev = await startWritable();
    const responses = await Promise.all([
      patch(
        path,
        JSON.stringify({ model: "model-a", effort: "high", revision: rev }),
      ),
      patch(
        path,
        JSON.stringify({ model: "model-b", effort: "low", revision: rev }),
      ),
    ]);
    expect(responses.map((response) => response.status).sort()).toEqual([
      200, 409,
    ]);
    const saved = JSON.parse(
      responses.find((response) => response.status === 200)?.body ?? "{}",
    );
    const conflict = JSON.parse(
      responses.find((response) => response.status === 409)?.body ?? "{}",
    );
    expect(conflict).toMatchObject({
      code: "configConflict",
      roles_config: saved.roles_config,
    });
    expect(entry(JSON.parse((await get("/api/overview")).body))).toEqual(
      entry(saved),
    );
    expect(await config()).toContain(`model: ${entry(saved)?.model}`);
    expect(await config()).toContain(`effort: ${entry(saved)?.effort}`);
  });

  it("rejects every other PATCH path and never writes through other methods", async () => {
    const rev = await startWritable();
    const before = await configBytes();
    const body = JSON.stringify({
      model: "model-x",
      effort: "high",
      revision: rev,
    });
    for (const other of [
      "/",
      "/api/overview",
      "/api/events",
      "/api/runs/r1",
      "/api/config",
      "/api/config/roles",
      "/api/config/roles/worker/model",
      "/api/config/roles/worker/effort",
      "/api/config/roles/worker/",
      "/api/config/host/",
      "/api/config/host/model",
    ]) {
      expect((await patch(other, body)).status).toBe(405);
      expect(await configBytes()).toEqual(before);
    }
    for (const method of ["GET", "HEAD", "POST", "PUT", "DELETE", "OPTIONS"]) {
      expect((await get(path, { method })).status).toBe(
        method === "GET" || method === "HEAD" ? 404 : 405,
      );
      expect(await configBytes()).toEqual(before);
    }
  });

  it("refuses every invalid request on each route without changing any bytes", async () => {
    const rev = await startWritable();
    const before = await configBytes();
    const body = JSON.stringify({ model: "model-x", revision: rev });
    const cases: [number, string, Record<string, string | null>?][] = [
      [403, body, { Origin: null }],
      [403, body, { Origin: "http://evil.example" }],
      [403, body, { "X-Fenrir-Token": null }],
      [403, body, { "X-Fenrir-Token": "0".repeat(64) }],
      [403, body, { Host: "evil.example:80" }],
      [415, body, { "Content-Type": "text/plain" }],
      [413, JSON.stringify({ model: "m".repeat(5000), revision: rev })],
      [
        413,
        JSON.stringify({ effort: "m".repeat(5000), revision: rev }),
        { "Transfer-Encoding": "chunked" },
      ],
      [400, "{not json"],
      ...[null, [], "text", 1, true].map((value): [number, string] => [
        400,
        JSON.stringify(value),
      ]),
      ...[1, true, [], {}].flatMap((value): [number, string][] => [
        [400, JSON.stringify({ model: value, revision: rev })],
        [400, JSON.stringify({ effort: value, revision: rev })],
      ]),
      [400, JSON.stringify({ model: "model-x" })],
      [400, JSON.stringify({ effort: "high", revision: null })],
      [400, JSON.stringify({ model: null, revision: 1 })],
      [400, JSON.stringify({ revision: rev })],
      [400, JSON.stringify({ model: null, extra: null, revision: rev })],
      [400, JSON.stringify({ model: null, constructor: {}, revision: rev })],
      [400, `{ "model": null, "__proto__": {}, "revision": "${rev}" }`],
      [422, JSON.stringify({ model: "-m", revision: rev })],
      [422, JSON.stringify({ model: "a\u0007b", revision: rev })],
      [422, JSON.stringify({ effort: "HIGH", revision: rev })],
      [
        422,
        JSON.stringify({ model: "model-x", effort: "high\n", revision: rev }),
      ],
      [
        409,
        JSON.stringify({
          model: "model-x",
          effort: "high",
          revision: "0".repeat(64),
        }),
      ],
    ];
    for (const [status, text, headers] of cases) {
      const response = await patch(path, text, headers);
      expect(response.status, text).toBe(status);
      expect(await configBytes()).toEqual(before);
      if (status === 409)
        expect(JSON.parse(response.body)).toMatchObject({
          code: "configConflict",
          roles_config: { status: "ok", revision: rev },
        });
    }
    for (const [status, other] of [
      [400, "/api/config/roles/%E0%A4%A"],
      [404, "/api/config/roles/nobody"],
      [404, "/api/config/roles/toString"],
      [405, "/api/overview"],
    ] as const) {
      expect((await patch(other, body)).status).toBe(status);
      expect(await configBytes()).toEqual(before);
    }
    expect((await get("/api/overview")).status).toBe(200);
  });

  it("returns the file as it is now on a conflict, and shows hand edits to open pages", async () => {
    const rev = await startWritable();
    const seen = events(
      "/api/events",
      (name, data) => name === "overview" && data.includes('"model":"by-hand"'),
    );
    await writeFile(join(root, ".fenrir/config.yaml"), await handEdited());
    await seen;
    const before = await configBytes();
    const conflict = await patch(
      path,
      JSON.stringify({ model: "model-x", revision: rev }),
    );
    expect(conflict.status).toBe(409);
    expect(entry(JSON.parse(conflict.body))?.model).toBe("by-hand");
    expect(JSON.parse(conflict.body).roles_config.revision).toBe(
      await revision(),
    );
    expect(await configBytes()).toEqual(before);
  });

  it("tells every open page about a conflict, even before the next poll", async () => {
    // A poll interval far longer than the test: only the write itself can push.
    await start({ pollMs: within(0.9) });
    token =
      /<meta name="fenrir-write-token" content="([0-9a-f]+)">/.exec(
        (await get("/")).body,
      )?.[1] ?? "";
    const rev = await revision();
    await writeFile(join(root, ".fenrir/config.yaml"), await handEdited());
    const seen = events(
      "/api/events",
      (name, data) => name === "overview" && data.includes('"model":"by-hand"'),
    );
    const before = await configBytes();
    const conflict = await patch(
      path,
      JSON.stringify({ model: "model-x", revision: rev }),
    );
    expect(conflict.status).toBe(409);
    expect(await configBytes()).toEqual(before);
    await seen;
  });

  it("writes a trimmed name, and shows an alias bomb as an invalid file", async () => {
    const rev = await startWritable();
    await patch(path, JSON.stringify({ model: "  model-x  ", revision: rev }));
    expect(await config()).toContain(
      target === "host" ? "  model: model-x\n" : "    model: model-x\n",
    );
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

describe("board settings", () => {
  const route = "/api/config/settings";
  const file = () => join(root, ".fenrir/config.yaml");
  const host = "host:\n  kind: claude\n  launch_args: [--allowedTools, Read]\n";
  const save = async (change: object, rev?: string) =>
    patch(
      route,
      JSON.stringify({ ...change, revision: rev ?? (await revision()) }),
    );

  it("shows the configuration in use with its defaults, but no verification commands", async () => {
    await appendFile(
      file(),
      `${host}  max_open: 3
verification:
  secret-check: example-check
agents:
  codex:
    command: ./example-codex
    models: [model-a]
skills:
  optional:
    - { name: example, source: example/skills, fallback: Go on without it. }
`,
    );
    await start();
    const { body } = await get("/api/overview");
    const { settings } = (JSON.parse(body) as BoardOverview).roles_config;
    expect(settings).toMatchObject({
      values: {
        "host.max_open": 3,
        "host.max_turns": 30,
        "sub_tickets.max_parallel": 2,
        "sub_tickets.max_count": 4,
        "board.auto_start": true,
      },
      defaults: [
        "host.max_turns",
        "sub_tickets.max_parallel",
        "sub_tickets.max_count",
        "board.auto_start",
        "agents.claude.command",
        "agents.agy.command",
      ],
      host_launch_args: ["--allowedTools", "Read"],
      agents: [
        { kind: "claude", command: "claude", models: [] },
        { kind: "codex", command: "./example-codex", models: ["model-a"] },
        { kind: "agy", command: "agy", models: [] },
      ],
      skills: [
        {
          name: "example",
          source: "example/skills",
          fallback: "Go on without it.",
        },
      ],
    });
    expect(settings?.roles[0]).toMatchObject({
      name: "worker",
      kind: "codex",
      plan_partner: true,
      reviewer: true,
    });
    expect(body).not.toContain("example-check");
    // Only the live server asks for them; a static export reads the default.
    expect((await readRoleConfig(root, new Map())).settings).toBeNull();
  });

  it("changes each listed setting, which the next reader of the file uses", async () => {
    await appendFile(file(), host);
    await startWritable();
    const expected = parse(await readFile(file(), "utf8"));
    for (const [key, value] of [
      ["host.max_open", 10],
      ["host.max_turns", 500],
      ["sub_tickets.max_parallel", 1],
      ["sub_tickets.max_count", 20],
      ["review.max_cycles", 2],
      ["board.auto_start", false],
    ] as const) {
      const response = await save({ [key]: value });
      expect(response.status, response.body).toBe(200);
      const { settings } = JSON.parse(response.body).roles_config;
      expect(settings.values[key]).toBe(value);
      expect(settings.defaults).not.toContain(key);
      const [section, name] = key.split(".") as [string, string];
      expected[section] = { ...expected[section], [name]: value };
      expect(parse(await readFile(file(), "utf8"))).toEqual(expected);
    }
    expect(await loadConfig(root)).toMatchObject({
      host: { max_open: 10, max_turns: 500 },
      sub_tickets: { max_parallel: 1, max_count: 20 },
      review: { max_cycles: 2 },
      board: { auto_start: false },
    });
  });

  it("refuses every other field, value and request without changing any bytes", async () => {
    await appendFile(file(), host);
    const rev = await startWritable();
    const before = await readFile(file());
    const refused: [number, object][] = [
      ...[
        "host.launch_args",
        "host.kind",
        "host.model",
        "roles.worker.launch_args",
        "roles.worker.kind",
        "plan_partner",
        "review.role",
        "verification.test",
        "agents.codex.command",
        "agents.codex.models",
        "skills.optional",
        "board",
        "__proto__x",
      ].map((key): [number, object] => [400, { [key]: 1 }]),
      [400, { "review.max_cycles": 1, "review.role": "worker" }],
      [400, {}],
      ...[null, "2", [2], { value: 2 }].map((value): [number, object] => [
        400,
        { "host.max_open": value },
      ]),
      ...[
        ["host.max_open", [0, 11, 1.5, true]],
        ["host.max_turns", [0, 501]],
        ["sub_tickets.max_parallel", [0, 11]],
        ["sub_tickets.max_count", [0, 21]],
        ["review.max_cycles", [0, 3]],
        ["board.auto_start", [0, 1]],
      ].flatMap(([key, values]) =>
        (values as unknown[]).map((value): [number, object] => [
          422,
          { [key as string]: value },
        ]),
      ),
      // One bad value keeps the good one out too.
      [422, { "host.max_open": 2, "host.max_turns": 0 }],
    ];
    for (const [status, change] of refused) {
      const response = await save(change, rev);
      expect(response.status, JSON.stringify(change)).toBe(status);
      expect(await readFile(file())).toEqual(before);
    }
    const body = JSON.stringify({ "host.max_open": 2, revision: rev });
    for (const [status, headers] of [
      [403, { Origin: "http://evil.example" }],
      [403, { "X-Fenrir-Token": null }],
      [403, { Host: "evil.example:80" }],
      [415, { "Content-Type": "text/plain" }],
    ] as const) {
      expect((await patch(route, body, headers)).status).toBe(status);
      expect(await readFile(file())).toEqual(before);
    }
    for (const method of ["POST", "PUT", "DELETE"])
      expect((await get(route, { method })).status).toBe(405);
  });

  it("reports a file changed by hand as a conflict and creates no host section", async () => {
    const rev = await startWritable();
    const missing = await save({ "host.max_open": 2 }, rev);
    expect(missing.status).toBe(404);
    expect(JSON.parse(missing.body).code).toBe("hostMissing");
    await appendFile(file(), "board:\n  auto_start: false\n");
    const before = await readFile(file());
    const conflict = await save({ "review.max_cycles": 2 }, rev);
    expect(conflict.status).toBe(409);
    expect(
      JSON.parse(conflict.body).roles_config.settings.values[
        "board.auto_start"
      ],
    ).toBe(false);
    expect(await readFile(file())).toEqual(before);
  });
});

describe("board config targets", () => {
  it("refuses a missing managed host without creating it or changing any bytes", async () => {
    const rev = await startWritable();
    const file = join(root, ".fenrir/config.yaml");
    const before = await readFile(file);
    for (const change of [
      { model: "model-x" },
      { effort: "high" },
      { model: null, effort: null },
    ]) {
      const response = await patch(
        "/api/config/host",
        JSON.stringify({ ...change, revision: rev }),
      );
      expect(response.status).toBe(404);
      expect(JSON.parse(response.body)).toMatchObject({
        code: "hostMissing",
        roles_config: { host: null },
      });
      expect(await readFile(file)).toEqual(before);
    }
  });

  it("writes roles named host and escaped slash names without writing the managed host", async () => {
    const roleConfig = { kind: "codex", packet: "worker" };
    const input = {
      host: { kind: "claude", model: "host-original", launch_args: [] },
      roles: {
        worker: { ...roleConfig },
        host: { ...roleConfig },
        "plan/partner": { ...roleConfig },
      },
      plan_partner: "worker",
      review: { role: "worker", max_cycles: 1 },
    };
    const file = join(root, ".fenrir/config.yaml");
    await writeFile(file, stringify(input));
    await startWritable();
    for (const role of ["host", "plan/partner"] as const) {
      const before = parse(await readFile(file, "utf8"));
      const response = await patch(
        `/api/config/roles/${encodeURIComponent(role)}`,
        JSON.stringify({
          model: "role-model",
          effort: "high",
          revision: await revision(),
        }),
      );
      expect(response.status, response.body).toBe(200);
      expect(
        JSON.parse(response.body).roles_config.roles.find(
          (entry: { name: string }) => entry.name === role,
        ),
      ).toMatchObject({
        model: "role-model",
        effort: "high",
      });
      before.roles[role] = {
        ...before.roles[role],
        model: "role-model",
        effort: "high",
      };
      expect(parse(await readFile(file, "utf8"))).toEqual(before);
    }
  });

  it("serializes concurrent host and role writes against the same file revision", async () => {
    const file = join(root, ".fenrir/config.yaml");
    await appendFile(file, "host:\n  kind: claude\n  launch_args: []\n");
    const rev = await startWritable();
    const responses = await Promise.all([
      patch(
        "/api/config/host",
        JSON.stringify({ model: "host-x", revision: rev }),
      ),
      patch(
        "/api/config/roles/worker",
        JSON.stringify({ effort: "high", revision: rev }),
      ),
    ]);
    expect(responses.map((response) => response.status).sort()).toEqual([
      200, 409,
    ]);
    const config = parse(await readFile(file, "utf8"));
    expect(
      Number(config.host.model === "host-x") +
        Number(config.roles.worker.effort === "high"),
    ).toBe(1);
    const conflict = JSON.parse(
      responses.find((response) => response.status === 409)?.body ?? "{}",
    );
    expect(conflict).toMatchObject({
      code: "configConflict",
      roles_config: { revision: await revision() },
    });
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
  it("serves event-derived sub-tickets with broken run.json and exports the same parent and spec lists", async () => {
    await appendEvent(root, "r1", {
      source: "host",
      type: "phase.marked",
      phase: "build",
      issues: [7],
    });
    await appendEvent(root, "r1", {
      source: "host",
      type: "task.added",
      task: "soil",
      title: "Prepare soil",
      owner: "worker",
      after: [],
      branch: "feat/soil",
    });
    await appendEvent(root, "r1", {
      source: "cli",
      type: "task.issue",
      task: "soil",
      issue: 11,
      url: "https://github.com/acme/garden/issues/11",
    });
    await appendEvent(root, "r1", {
      source: "host",
      type: "task.status",
      task: "soil",
      status: "done",
    });
    await appendEvent(root, "r1", {
      source: "host",
      type: "task.added",
      task: "water",
      title: "Add water",
      owner: "worker",
      after: ["soil", "t1"],
      branch: "feat/water",
    });
    await appendEvent(root, "r1", {
      source: "cli",
      type: "agent.dispatched",
      agent: "builder",
      attempt: 1,
      role: "worker",
      kind: "codex",
      branch: "feat/water",
      task: "water",
      resumed: false,
    });
    await appendEvent(root, "r1", {
      source: "host",
      type: "task.added",
      task: "flowers",
      title: "Plant flowers",
      owner: "worker",
      after: ["water"],
      branch: "feat/flowers",
    });
    await writeFile(join(root, ".fenrir/runs/r1/run.json"), "{broken");
    const trackerData = await fakeTracker().poll();
    trackerData.issues = [
      {
        number: 11,
        title: "Prepare soil",
        url: "https://github.com/acme/garden/issues/11",
        state: "open",
        labels: [],
        updated_at: "2026-01-04T00:00:00.000Z",
        closed_at: null,
        prs: [],
      },
    ];
    const otherSpec = buildSpecDetail(
      issue(20, { subIssues: [issue(21)] }),
      new Map(),
    );
    trackerData.specs.push(otherSpec.spec);
    trackerData.details = new Map([...trackerData.details, [20, otherSpec]]);
    const tracker = { poll: async () => trackerData };
    await start({ tracker });
    await events("/api/events?spec=7", (name) => name === "spec");
    const live: BoardOverview = JSON.parse((await get("/api/overview")).body);
    expect(live.tracking.columns.build[0]?.sub_tickets).toMatchObject([
      { id: "soil", number: 11, status: "done", after: [], lane: null },
      {
        id: "water",
        number: null,
        status: "running",
        after: ["soil"],
        lane: { kind: "codex", status: "starting" },
      },
      {
        id: "flowers",
        number: null,
        status: "planned",
        after: ["water"],
        lane: null,
      },
    ]);
    expect(live.tracking.columns.todo.map((card) => card.key)).toEqual([
      "spec:20",
    ]);
    expect(live.tracking.columns.todo[0]?.sub_tickets).toMatchObject([
      { id: "#21", number: 21, lane: null },
    ]);
    expect(live.tracking.counts).toEqual({
      todo: 1,
      in_progress: 1,
      waiting: 0,
      done: 0,
    });
    const exported = await collectBoardSnapshot({ root, tracker });
    expect(exported.overview.tracking).toEqual(live.tracking);
    expect(exported.overview.runs).toEqual(live.runs);
    expect(exported.runs.r1?.summary.sub_tickets).toEqual(
      live.runs[0]?.sub_tickets,
    );
  });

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
    expect(
      overview.tracking.columns.todo[0]?.sub_tickets.map((ticket) => ticket.id),
    ).toEqual(["#8", "#9"]);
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
    expect(first.map((e) => e.name)).toEqual(["board", "overview", "run"]);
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
