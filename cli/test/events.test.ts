import { execFile } from "node:child_process";
import { appendFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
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
import { status } from "../src/commands/status.js";
import { mark, taskAdd, taskSet } from "../src/commands/task.js";
import {
  appendEvent,
  detailLimit,
  eventsFile,
  formatEvent,
  readEvents,
  summaryLimit,
} from "../src/events/log.js";
import {
  eventSchema,
  type NewEvent,
  type RunEvent,
} from "../src/events/schema.js";
import { reduceTasks } from "../src/events/tasks.js";
import { cli } from "./helpers/cli.js";
import { createRepoTemplate, type RepoTemplate } from "./helpers/git-repo.js";
import { within } from "./helpers/timing.js";

const exec = promisify(execFile);
const loader = import.meta.resolve("tsx");
const appender = fileURLToPath(
  new URL("./fixtures/append-events.ts", import.meta.url),
);

let root: string;
let template: RepoTemplate;

beforeAll(async () => {
  template = await createRepoTemplate({ files: { "worker.md": "Worker." } });
});

beforeEach(async () => {
  root = await template.copy("fenrir-events");
  await mkdir(join(root, ".fenrir"));
  await writeFile(
    join(root, ".fenrir/config.yaml"),
    stringify({
      roles: { worker: { kind: "codex", instructions: "worker.md" } },
      plan_partner: "worker",
      review: { role: "worker", max_cycles: 1 },
    }),
  );
});

afterEach(async () =>
  rm(root, { recursive: true, force: true, maxRetries: 20 }),
);

afterAll(async () => template.dispose());

function at(second: number): string {
  return new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString();
}

describe("event log", () => {
  const dispatched = {
    source: "cli",
    type: "agent.dispatched",
    agent: "agent-1",
    attempt: 1,
    role: "worker",
    kind: "codex",
    branch: "feat/task",
    task: null,
    resumed: false,
  } as const satisfies NewEvent;
  const turn = {
    source: "cli",
    type: "host.turn_started",
    turn: 1,
  } as const satisfies NewEvent;

  it.each(["requested", "home", "provider"] as const)(
    "retains the new session reason in dispatched events (%s)",
    (new_session) => {
      const line = formatEvent("example", { ...dispatched, new_session });
      expect(eventSchema.parse(JSON.parse(line))).toMatchObject({
        type: "agent.dispatched",
        resumed: false,
        new_session,
      });
    },
  );

  it("reads legacy dispatch and host turn logs without effort or host model", async () => {
    const directory = join(root, ".fenrir/runs/legacy");
    await mkdir(directory, { recursive: true });
    const old = [dispatched, turn].map((event) => ({
      at: at(1),
      run: "legacy",
      ...event,
    }));
    await writeFile(
      eventsFile(root, "legacy"),
      `${old.map((event) => JSON.stringify(event)).join("\n")}\n`,
    );
    expect(await readEvents(root, "legacy")).toEqual(old);
    for (const event of await readEvents(root, "legacy")) {
      expect(event).not.toHaveProperty("model");
      expect(event).not.toHaveProperty("effort");
    }
  });

  it("round-trips configured effort on dispatches and model and effort on host turns", async () => {
    await appendEvent(root, "configured", {
      ...dispatched,
      model: "worker-model",
      effort: "high",
    });
    await appendEvent(root, "configured", {
      ...turn,
      model: "host-model",
      effort: "low",
    });
    expect(await readEvents(root, "configured")).toMatchObject([
      { ...dispatched, model: "worker-model", effort: "high" },
      { ...turn, model: "host-model", effort: "low" },
    ]);
  });

  it("rejects empty effort and empty host turn model", () => {
    for (const event of [
      { ...dispatched, effort: "" },
      { ...turn, effort: "" },
      { ...turn, model: "" },
    ]) {
      expect(
        eventSchema.safeParse({ at: at(1), run: "r", ...event }).success,
      ).toBe(false);
    }
  });

  it("bounds activity text to one summary line and a capped detail", () => {
    const line = formatEvent("r", {
      source: "agent",
      type: "agent.activity",
      agent: "a",
      attempt: 1,
      kind: "message",
      summary: `first\r\n  second${"y".repeat(summaryLimit)}`,
      detail: "z".repeat(detailLimit * 2),
    });
    expect(line.endsWith("\n")).toBe(true);
    expect(line.slice(0, -1)).not.toContain("\n");
    const event = JSON.parse(line);
    expect(event.summary.startsWith("first second")).toBe(true);
    expect(event.summary).toHaveLength(summaryLimit);
    expect(event.detail).toHaveLength(detailLimit);
    expect(event).toMatchObject({ run: "r", source: "agent" });
  });

  it("drops blank detail and rejects events outside the schema", () => {
    const event = JSON.parse(
      formatEvent("r", {
        source: "agent",
        type: "agent.activity",
        agent: "a",
        attempt: 1,
        kind: "tool",
        summary: "read",
        detail: "  ",
      }),
    );
    expect(event).not.toHaveProperty("detail");
    expect(() =>
      formatEvent("r", {
        source: "host",
        type: "phase.marked",
        phase: "deploy" as "plan",
      }),
    ).toThrow();
  });

  it("skips torn and foreign lines, and reads a missing log as empty", async () => {
    expect(await readEvents(root, "fresh")).toEqual([]);
    await mark("plan", { run: "fresh" }, root);
    await appendFile(eventsFile(root, "fresh"), '{"not":"an event"}\n{"at":');
    const events = await readEvents(root, "fresh");
    expect(events.map((event) => event.type)).toEqual(["phase.marked"]);
  });

  it("writes no Git ignore rules beside the log", async () => {
    await mark("plan", { run: "local" }, root);
    const { stdout } = await exec(
      "git",
      ["ls-files", "--others", "--exclude-standard", ".fenrir"],
      { cwd: root, windowsHide: true },
    );
    // Nothing under .fenrir/ is hidden from Git: the config and the log both show.
    expect(stdout.trim().split("\n").sort()).toEqual([
      ".fenrir/config.yaml",
      ".fenrir/runs/local/events.jsonl",
    ]);
  });

  it("keeps every line whole with concurrent writer processes", async () => {
    const writers = 20;
    const count = 25;
    await Promise.all(
      Array.from({ length: writers }, (_, writer) =>
        exec(
          process.execPath,
          [
            "--import",
            loader,
            appender,
            root,
            "busy",
            String(writer),
            String(count),
          ],
          { timeout: within(0.8), windowsHide: true },
        ),
      ),
    );
    const lines = (await readFile(eventsFile(root, "busy"), "utf8"))
      .split("\n")
      .filter(Boolean);
    expect(lines).toHaveLength(writers * count);
    const events = await readEvents(root, "busy");
    expect(events).toHaveLength(writers * count);
    const seen = new Set(
      events.flatMap((event) =>
        event.type === "agent.activity" &&
        event.detail?.startsWith(`${event.summary}:`)
          ? [event.summary]
          : [],
      ),
    );
    expect(seen.size).toBe(writers * count);
  });
});

describe("task reducer", () => {
  const base = { run: "r", source: "host" } as const;
  const added = (task: string, second: number, after: string[] = []) =>
    ({
      ...base,
      at: at(second),
      type: "task.added",
      task,
      title: task,
      owner: "host",
      after,
    }) satisfies RunEvent;
  const set = (task: string, second: number, status: "done" | "rework") =>
    ({
      ...base,
      at: at(second),
      type: "task.status",
      task,
      status,
    }) satisfies RunEvent;
  const cli = { run: "r", source: "cli", agent: "agent-1" } as const;

  it("keeps the latest verdict until a new dispatch and preserves creation time", () => {
    const events: RunEvent[] = [added("review", 1)];
    expect(reduceTasks(events)[0]).toMatchObject({
      verdict: null,
      created_at: at(1),
    });
    events.push({ ...set("review", 2, "done"), verdict: "needs_changes" });
    events.push(set("review", 3, "rework"));
    expect(reduceTasks(events)[0]?.verdict).toBe("needs_changes");
    events.push({ ...set("review", 4, "done"), verdict: "passed" });
    expect(reduceTasks(events)[0]?.verdict).toBe("passed");
    events.push({
      ...cli,
      at: at(5),
      type: "agent.dispatched",
      attempt: 1,
      role: "worker",
      kind: "codex",
      branch: "feat/x",
      task: "review",
      resumed: false,
    });
    expect(reduceTasks(events)[0]).toMatchObject({
      verdict: null,
      created_at: at(1),
      status: "running",
    });
  });

  it("moves a task from planned to done through an agent attempt", () => {
    const events: RunEvent[] = [added("plan", 1), added("card", 2, ["plan"])];
    const statuses = (list: RunEvent[]) =>
      Object.fromEntries(
        reduceTasks(list).map((task) => [task.id, task.status]),
      );
    expect(statuses(events)).toEqual({ plan: "ready", card: "planned" });
    events.push(set("plan", 3, "done"));
    expect(statuses(events)).toEqual({ plan: "done", card: "ready" });
    events.push({
      ...cli,
      at: at(4),
      type: "agent.dispatched",
      attempt: 1,
      role: "worker",
      kind: "codex",
      branch: "feat/x",
      task: "card",
      resumed: false,
    });
    expect(statuses(events).card).toBe("running");
    events.push({
      ...cli,
      at: at(5),
      type: "agent.exited",
      attempt: 1,
      status: "failed",
      exit_code: 1,
      recovered: false,
    });
    expect(statuses(events).card).toBe("checking");
    events.push(set("card", 6, "rework"), {
      ...cli,
      at: at(7),
      type: "agent.dispatched",
      attempt: 2,
      role: "worker",
      kind: "codex",
      branch: "feat/x",
      task: "card",
      resumed: true,
    });
    events.push(set("card", 8, "done"));
    const card = reduceTasks(events).find((task) => task.id === "card");
    expect(card).toMatchObject({
      status: "done",
      attempts: [
        { agent: "agent-1", attempt: 1, status: "failed" },
        { agent: "agent-1", attempt: 2, status: "running" },
      ],
      updated_at: at(8),
    });
  });

  it("keeps the host's decision when the agent's exit is recorded later", () => {
    const tasks = reduceTasks([
      added("card", 1),
      {
        ...cli,
        at: at(2),
        type: "agent.dispatched",
        attempt: 1,
        role: "worker",
        kind: "codex",
        branch: "feat/x",
        task: "card",
        resumed: false,
      },
      set("card", 3, "done"),
      {
        ...cli,
        at: at(4),
        type: "agent.exited",
        attempt: 1,
        status: "succeeded",
        exit_code: 0,
        recovered: false,
      },
    ]);
    expect(tasks[0]).toMatchObject({
      status: "done",
      attempts: [{ attempt: 1, status: "succeeded" }],
    });
  });

  it("ignores events for unknown tasks and duplicate registrations", () => {
    const tasks = reduceTasks([
      added("a", 1),
      { ...added("a", 2), title: "other" },
      set("ghost", 3, "done"),
    ]);
    expect(tasks).toHaveLength(1);
    expect(tasks[0]?.title).toBe("a");
  });
});

describe("task and mark commands", () => {
  it("registers and forwards verdict and send-back flags through the CLI", async () => {
    await taskAdd("x", { run: "r", title: "Work", owner: "host" }, root);
    await taskAdd("y", { run: "r", title: "Review", owner: "host" }, root);
    for (const verdict of ["needs_changes", "passed"]) {
      expect(
        (
          await cli(
            [
              "task",
              "set",
              "y",
              "done",
              "--run",
              "r",
              "--verdict",
              verdict,
              "--note",
              "Reason",
            ],
            root,
          )
        ).code,
      ).toBe(0);
      expect((await readEvents(root, "r")).at(-1)).toMatchObject({
        type: "task.status",
        task: "y",
        status: "done",
        verdict,
      });
    }
    expect(
      (
        await cli(
          [
            "task",
            "set",
            "x",
            "rework",
            "--run",
            "r",
            "--by",
            "y",
            "--note",
            "why",
          ],
          root,
        )
      ).code,
    ).toBe(0);
    const last = (await readEvents(root, "r")).at(-1);
    expect(last).toMatchObject({
      task: "x",
      status: "rework",
      by: "y",
      note: "why",
    });
    expect(last).not.toHaveProperty("verdict");
    await taskSet("x", "done", { run: "r" }, root);
    const plain = (await readEvents(root, "r")).at(-1);
    expect(plain).not.toHaveProperty("by");
    expect(plain).not.toHaveProperty("verdict");
  });

  it.each<[string, string[], string]>([
    [
      "ready",
      ["--verdict", "passed"],
      '--verdict is only valid with status "done".',
    ],
    [
      "done",
      ["--verdict", "unknown"],
      'Invalid verdict "unknown". Use one of: passed, needs_changes.',
    ],
    ["done", ["--by", "y"], '--by is only valid with status "rework".'],
    [
      "waiting-user",
      ["--note", " "],
      'Status "waiting-user" needs --note with what the user must decide.',
    ],
    ["rework", [], 'Status "rework" needs --note with what is wrong.'],
    [
      "done",
      ["--verdict", "needs_changes"],
      'Verdict "needs_changes" needs --note with what must change.',
    ],
    [
      "rework",
      ["--by", "../y"],
      'Invalid task id "../y". Use 1–128 letters, digits, underscores or hyphens, starting with a letter or digit.',
    ],
    ["rework", ["--by", "x"], 'Task "x" cannot be sent back by itself.'],
    [
      "rework",
      ["--by", "y", "--note", "Wrong"],
      'Unknown --by task "y" in run "r". Add it first.',
    ],
  ])(
    "rejects %s %j with exit 1 and an unchanged log",
    async (status, flags, message) => {
      await taskAdd("x", { run: "r", title: "Work", owner: "host" }, root);
      await taskAdd(
        "y",
        { run: "other", title: "Other run", owner: "host" },
        root,
      );
      const before = await readFile(eventsFile(root, "r"), "utf8");
      if (status === "ready") {
        const result = await cli(
          ["task", "set", "x", status, "--run", "r", ...flags],
          root,
        );
        expect(result).toMatchObject({ code: 1, stderr: `${message}\n` });
      } else {
        const options: {
          run: string;
          verdict?: string;
          by?: string;
          note?: string;
        } = { run: "r" };
        for (let index = 0; index < flags.length; index += 2)
          Object.assign(options, {
            [flags[index]?.slice(2) ?? ""]: flags[index + 1],
          });
        await expect(
          taskSet(
            "x",
            status as "done" | "rework" | "waiting-user" | "ready",
            options,
            root,
          ),
        ).rejects.toMatchObject({ message });
      }
      expect(await readFile(eventsFile(root, "r"), "utf8")).toBe(before);
    },
  );

  it("lists verdict and send-back options in task set help", async () => {
    const result = await cli(["task", "set", "--help"], root);
    expect(result.code).toBe(0);
    const { stdout } = result;
    expect(stdout).toContain("--verdict <verdict>");
    expect(stdout).toContain("--by <task>");
  });

  it("records tasks, statuses and phases before the first dispatch", async () => {
    await mark("plan", { run: "r1", note: "starting" }, root);
    await taskAdd(
      "plan",
      { run: "r1", title: "Merge plans", owner: "host" },
      root,
    );
    await taskAdd(
      "card-1",
      { run: "r1", title: "Parsers", owner: "worker", after: ["plan"] },
      root,
    );
    await writeFile(join(root, "notes.md"), "evidence");
    await taskSet(
      "plan",
      "done",
      { run: "r1", ref: "../notes.md" },
      join(root, ".fenrir"),
    );
    const events = await readEvents(root, "r1");
    expect(events.map((event) => event.type)).toEqual([
      "phase.marked",
      "task.added",
      "task.added",
      "task.status",
    ]);
    expect(events[3]).toMatchObject({ ref: "notes.md", status: "done" });
    const shown = JSON.parse(await status({ run: "r1", json: true }, root));
    expect(shown.agents).toEqual([]);
    expect(
      shown.tasks.map((task: { id: string; status: string }) => [
        task.id,
        task.status,
      ]),
    ).toEqual([
      ["plan", "done"],
      ["card-1", "ready"],
    ]);
    expect(await status({ run: "r1" }, root)).toContain(
      "card-1\tworker\tready\tplan\t0\tParsers",
    );
  });

  it.each([
    [
      "a duplicate task",
      () => taskAdd("t", { run: "r", title: "t", owner: "host" }, root),
      "already exists",
    ],
    [
      "an unknown dependency",
      () =>
        taskAdd(
          "u",
          { run: "r", title: "u", owner: "host", after: ["nope"] },
          root,
        ),
      "Unknown --after",
    ],
    [
      "a self dependency",
      () =>
        taskAdd(
          "u",
          { run: "r", title: "u", owner: "host", after: ["u"] },
          root,
        ),
      "itself",
    ],
    [
      "an unknown owner",
      () => taskAdd("u", { run: "r", title: "u", owner: "robot" }, root),
      "Unknown owner",
    ],
    [
      "an invalid task id",
      () => taskAdd("../x", { run: "r", title: "u", owner: "host" }, root),
      "Invalid task id",
    ],
    [
      "a blank title",
      () => taskAdd("u", { run: "r", title: " ", owner: "host" }, root),
      "--title",
    ],
    [
      "an unknown task",
      () => taskSet("nope", "done", { run: "r" }, root),
      "fenrir task add",
    ],
    [
      "an invalid status",
      () => taskSet("t", "finished", { run: "r" }, root),
      "Invalid status",
    ],
    [
      "failed without a note",
      () => taskSet("t", "failed", { run: "r" }, root),
      "--note",
    ],
    [
      "dropped without a note",
      () => taskSet("t", "dropped", { run: "r", note: " " }, root),
      "--note",
    ],
    [
      "a ref outside the project",
      () => taskSet("t", "done", { run: "r", ref: "../elsewhere.md" }, root),
      "inside the project",
    ],
    [
      "a ref to the project root",
      () => taskSet("t", "done", { run: "r", ref: "." }, root),
      "inside the project",
    ],
    [
      "an invalid phase",
      () => mark("deploy", { run: "r" }, root),
      "Invalid phase",
    ],
    [
      "a non-numeric issue",
      () => mark("plan", { run: "r", issue: ["20", "x"] }, root),
      "Invalid issue number",
    ],
    [
      "a zero issue",
      () => mark("plan", { run: "r", issue: ["0"] }, root),
      "Invalid issue number",
    ],
    [
      "an empty title",
      () => mark("plan", { run: "r", title: "  " }, root),
      "non-empty --title",
    ],
  ])("rejects %s", async (_name, call, message) => {
    await taskAdd("t", { run: "r", title: "t", owner: "host" }, root);
    await expect(call()).rejects.toThrow(message);
    expect(await readEvents(root, "r")).toHaveLength(1);
  });

  it("records the requirement's issues and title on the phase", async () => {
    await mark(
      "plan",
      { run: "req", issue: ["37", "33", "37"], title: " Model and usage " },
      root,
    );
    await mark("build", { run: "req" }, root);
    const [plan, build] = await readEvents(root, "req");
    expect(plan).toMatchObject({
      type: "phase.marked",
      phase: "plan",
      issues: [33, 37],
      title: "Model and usage",
    });
    expect(build).not.toHaveProperty("issues");
    expect(build).not.toHaveProperty("title");
  });

  it("writes only to a named run, also when a current run exists", async () => {
    await mkdir(join(root, ".fenrir"), { recursive: true });
    await writeFile(join(root, ".fenrir/current-run"), "current\n");
    await expect(mark("plan", {}, root)).rejects.toThrow("--run");
    await expect(
      taskAdd("card", { title: "Card", owner: "host" }, root),
    ).rejects.toThrow("--run");
    expect(await readEvents(root, "current")).toEqual([]);
  });

  it("refuses the merge phase until a fix is reviewed or the user decides", async () => {
    const run = "fix";
    const add = (task: string, owner: string, after: string[] = []) =>
      taskAdd(task, { run, title: task, owner, after }, root);
    const done = (task: string, verdict?: string) =>
      taskSet(
        task,
        "done",
        { run, note: "note", ...(verdict ? { verdict } : {}) },
        root,
      );
    await add("review-1", "host");
    await done("review-1", "needs_changes");
    await expect(mark("merge", { run }, root)).rejects.toThrow("review-1");
    // An unrelated answer from the user is no decision about the review.
    await add("signoff", "user");
    await done("signoff");
    await expect(mark("merge", { run }, root)).rejects.toThrow("review-1");
    await add("review-2", "host", ["review-1"]);
    await done("review-2", "passed");
    await mark("merge", { run }, root);
    await add("review-3", "host");
    await done("review-3", "needs_changes");
    await expect(mark("merge", { run }, root)).rejects.toThrow("review-3");
    await add("decide", "user", ["review-3"]);
    await done("decide");
    await mark("merge", { run }, root);
  });

  it("leaves status unchanged for runs without tasks", async () => {
    await appendEvent(root, "quiet", {
      source: "host",
      type: "phase.marked",
      phase: "plan",
    });
    expect(
      JSON.parse(await status({ run: "quiet", json: true }, root)),
    ).toEqual({
      run: "quiet",
      agents: [],
    });
    await expect(status({ run: "missing" }, root)).rejects.toThrow(
      'Cannot read run "missing"',
    );
  });
});
