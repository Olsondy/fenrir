import { execFile } from "node:child_process";
import {
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { stringify } from "yaml";
import { watch } from "../src/commands/watch.js";
import { readEvents } from "../src/events/log.js";
import {
  type AgentRecord,
  readRun,
  readRunOrEmpty,
  withRunLock,
  writeRun,
} from "../src/run/store.js";
import { bundledSkillDir } from "../src/skills/paths.js";
import { windows } from "./helpers/platform.js";
import { holdWorktrees } from "./helpers/slow-worktree.js";
import { within, withinSeconds } from "./helpers/timing.js";

const exec = promisify(execFile);
// Windows has no signals: a killed process exits with code 1, not null.
const signalExitCode = windows ? 1 : null;
const entrypoint = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
const loader = import.meta.resolve("tsx");
const fixture = fileURLToPath(
  new URL("./fixtures/fake-agent.cjs", import.meta.url),
);

/**
 * Lifecycle of one attempt in the event log: dispatched first, then at most
 * one start, at most one session, activity, and exactly one exit, in order.
 * Returns the attempt's event types for further checks.
 */
async function expectLifecycle(
  root: string,
  run: string,
  agent: string,
  attempt = 1,
): Promise<string[]> {
  const types = (await readEvents(root, run))
    .filter(
      (event) =>
        "agent" in event && event.agent === agent && event.attempt === attempt,
    )
    .map((event) => event.type);
  const order = [
    "agent.dispatched",
    "agent.started",
    "agent.session",
    "agent.activity",
    "agent.exited",
    "agent.reported",
  ];
  // Model and usage records interleave with activity.
  const rank = (type: string) =>
    order.indexOf(
      type === "agent.model" || type === "agent.usage"
        ? "agent.activity"
        : type,
    );
  const ranks = types.map(rank);
  expect(ranks, `out of order: ${types.join(", ")}`).toEqual(
    [...ranks].sort((a, b) => a - b),
  );
  for (const once of ["agent.dispatched", "agent.exited"]) {
    expect(
      types.filter((type) => type === once),
      once,
    ).toHaveLength(1);
  }
  for (const atMostOnce of [
    "agent.started",
    "agent.session",
    "agent.reported",
  ]) {
    expect(
      types.filter((type) => type === atMostOnce).length,
      atMostOnce,
    ).toBeLessThanOrEqual(1);
  }
  return types;
}

describe("dispatch, status and watch with a fake adapter", () => {
  let root: string;
  let command: string;
  let launchArgs: string[];

  beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), "fenrir-dispatch-")));
    command = join(root, "fake adapter.cjs");
    launchArgs = [];
    await copyFile(fixture, command);
    await chmod(command, 0o755);
    await mkdir(join(root, ".fenrir"));
    await writeFile(join(root, "worker.md"), "Follow the worker instructions.");
    await writeFile(
      join(root, "task.txt"),
      "Task with spaces, 'quotes', $(touch injected), and `backticks`.",
    );
    await git("init", "-b", "main");
    await git("config", "user.name", "Test User");
    await git("config", "user.email", "test@example.com");
    await git("add", "worker.md");
    await git("commit", "-m", "test: initialize fixture");
    await configure();
  });

  afterEach(async () => {
    const runs = await readdir(join(root, ".fenrir/runs")).catch(() => []);
    for (const id of runs) {
      const run = await readRun(root, id).catch(() => null);
      for (const agent of run?.agents ?? []) {
        if (agent.status === "running" && agent.pid) {
          try {
            process.kill(agent.pid, "SIGTERM");
          } catch {}
          const deadline = Date.now() + within(0.2);
          while (isAlive(agent.monitor_pid) && Date.now() < deadline) {
            const current = await readRun(root, id).catch(() => null);
            if (
              current?.agents.find((entry) => entry.name === agent.name)
                ?.status !== "running"
            )
              break;
            await setTimeout(20);
          }
          // Only agents that were still running: a finished agent's pids may
          // already belong to unrelated processes.
          for (const pid of [agent.monitor_pid, agent.pid]) {
            if (!pid || !isAlive(pid)) continue;
            try {
              process.kill(pid, "SIGKILL");
            } catch {}
          }
        }
      }
    }
    // Windows cannot remove a directory while an exiting monitor still has
    // its cwd there; retry instead of racing the monitor's exit.
    await rm(root, {
      recursive: true,
      force: true,
      maxRetries: 20,
      retryDelay: 100,
    });
  });

  function git(...args: string[]) {
    return exec("git", args, { cwd: root });
  }

  function isAlive(pid: number | null | undefined): boolean {
    if (!pid) return false;
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ESRCH") return false;
      if (code === "EPERM") return true;
      throw error;
    }
  }

  async function configure(
    worker = "codex",
    reviewer = "claude",
    model?: string,
  ) {
    await writeFile(
      join(root, ".fenrir/config.yaml"),
      stringify({
        roles: {
          worker: {
            kind: worker,
            instructions: "worker.md",
            launch_args: launchArgs,
            ...(model ? { model } : {}),
          },
          reviewer: {
            kind: reviewer,
            instructions: "worker.md",
            launch_args: launchArgs,
          },
        },
        plan_partner: "reviewer",
        review: { role: "reviewer", max_cycles: 2 },
        agents: Object.fromEntries(
          ["codex", "claude", "agy"].map((kind) => [kind, { command }]),
        ),
      }),
    );
  }

  async function cli(args: string[], cwd = root) {
    try {
      const result = await exec(
        process.execPath,
        ["--import", loader, entrypoint, ...args],
        { cwd, timeout: within(0.8) },
      );
      return { ...result, code: 0 };
    } catch (error) {
      const result = error as Error & {
        stdout: string;
        stderr: string;
        code: number;
      };
      return {
        stdout: result.stdout,
        stderr: result.stderr,
        code: result.code,
      };
    }
  }

  async function dispatch(
    branch = "feat/task",
    extra: string[] = [],
    cwd = root,
  ) {
    return cli(
      [
        "dispatch",
        "--role",
        "worker",
        "--branch",
        branch,
        "--prompt-file",
        join(root, "task.txt"),
        ...(extra.includes("--run") ? [] : ["--run", "test"]),
        ...extra,
      ],
      cwd,
    );
  }

  async function waitFor(
    id: string,
    name: string,
    predicate: (agent: AgentRecord) => boolean,
  ) {
    const deadline = Date.now() + within(0.4);
    for (;;) {
      const run = await readRun(root, id);
      const agent = run.agents.find((entry) => entry.name === name);
      if (agent && predicate(agent)) return agent;
      if (Date.now() >= deadline)
        throw new Error(
          `Timed out waiting for ${name}: ${JSON.stringify(agent)}`,
        );
      await setTimeout(20);
    }
  }

  async function completed(
    id: string,
    result: Awaited<ReturnType<typeof dispatch>>,
  ) {
    expect(result.stderr).toBe("");
    expect(result.code).toBe(0);
    return waitFor(
      id,
      result.stdout.trim(),
      (agent) => agent.status !== "running",
    );
  }

  it("detaches, streams logs and session ids, persists completion after the caller exits", async () => {
    const gate = join(root, "release");
    launchArgs = [`--fake-gate=${gate}`, "--sandbox", "workspace-write"];
    await configure();
    const result = await dispatch("feat/task", ["--run", "test"]);
    expect(result.code).toBe(0);
    expect(result.stdout).toMatch(/^agent-[a-f0-9-]+\n$/);
    const running = await waitFor(
      "test",
      result.stdout.trim(),
      (agent) => !!agent.session_id,
    );
    expect(running.status).toBe("running");
    expect(running.pid).toBeGreaterThan(0);
    expect(running.monitor_pid).toBeGreaterThan(0);
    const log = await readFile(running.log, "utf8");
    expect(log).toContain("thread.started");
    expect(log).toContain("fake stderr");
    const snapshot = await cli(["status", "--json"]);
    const state = JSON.parse(snapshot.stdout);
    expect(state.run).toBe("test");
    expect(state.agents[0]).toMatchObject({
      role: "worker",
      kind: "codex",
      status: "running",
      exit_code: null,
      log: running.log,
    });
    expect(state.agents[0].elapsed).toBeGreaterThanOrEqual(0);
    await writeFile(gate, "");
    const agent = await completed("test", result);
    expect(agent).toMatchObject({
      status: "succeeded",
      exit_code: 0,
      session_id: "fake-session",
    });
    expect(agent.ended_at).not.toBeNull();
    expect(await readFile(agent.final_message_file, "utf8")).toBe("completed");
    expect((await git("branch", "--show-current")).stdout.trim()).toBe("main");
    const receipt = JSON.parse(
      await readFile(join(agent.worktree, "receipt.json"), "utf8"),
    );
    expect(receipt.cwd).toBe(join(root, ".worktree/feat/task"));
    expect(receipt.args).toContain("--sandbox");
    expect(receipt.args).not.toContain("--yolo");
    // The prompt arrives on stdin; argv ends with codex's stdin marker.
    expect(receipt.args.at(-1)).toBe("-");
    expect(receipt.stdin).toBe(
      `Follow the worker instructions.\n\n${await readFile(join(root, "task.txt"), "utf8")}`,
    );
    expect((await cli(["status", "--run", "test"])).stdout).toContain(
      "succeeded",
    );
  });

  it("reuses the worktree and agent identity when resuming a session", async () => {
    const first = await completed(
      "test",
      await dispatch("feat/task", ["--run", "test"]),
    );
    const second = await completed(
      "test",
      await dispatch("feat/task", ["--resume", first.name], first.worktree),
    );
    expect(second.name).toBe(first.name);
    expect(second.session_id).toBe(first.session_id);
    expect(second.worktree).toBe(first.worktree);
    expect(second.final_message_file).not.toBe(first.final_message_file);
    expect(await readFile(second.final_message_file, "utf8")).toBe("resumed");
    expect((await readRun(root, "test")).agents).toHaveLength(1);
    const receipt = JSON.parse(
      await readFile(join(second.worktree, "receipt.json"), "utf8"),
    );
    expect(receipt.args).toContain("resume");
    expect(receipt.args).toContain(first.session_id);
    expect((await git("branch", "--show-current")).stdout.trim()).toBe("main");
  });

  it.each([
    [0, "codex", "claude"],
    [1, "claude", "codex"],
    [2, "agy", "codex"],
  ] as const)(
    "selects commands from role kinds in config (%s)",
    async (index, worker, reviewer) => {
      await configure(worker, reviewer);
      for (const role of ["worker", "reviewer"]) {
        const branch = `feat/${role}-${index}`;
        const result = await cli([
          "dispatch",
          "--role",
          role,
          "--branch",
          branch,
          "--prompt-file",
          "task.txt",
          "--run",
          "swap",
        ]);
        const agent = await completed("swap", result);
        expect(agent.kind).toBe(role === "worker" ? worker : reviewer);
        const receipt = JSON.parse(
          await readFile(join(agent.worktree, "receipt.json"), "utf8"),
        );
        expect(receipt.kind).toBe(agent.kind);
      }
    },
  );

  it("serializes concurrent dispatches and completions without losing agents", async () => {
    const results = await Promise.all([
      dispatch("feat/one", ["--run", "test"]),
      dispatch("feat/two", ["--run", "test"]),
    ]);
    await Promise.all(results.map((result) => completed("test", result)));
    const run = await readRun(root, "test");
    expect(run.agents).toHaveLength(2);
    expect(run.agents.every((agent) => agent.status === "succeeded")).toBe(
      true,
    );
  });

  it("starts a monitor and serves other commands while another dispatch prepares its worktree", async () => {
    const gate = join(root, "release");
    launchArgs = [`--fake-gate=${gate}`];
    await configure();
    const held = await holdWorktrees(root, "one", "two");
    try {
      const first = dispatch("feat/one");
      await held.one.started();
      const second = dispatch("feat/two");
      await held.one.release();
      await held.two.started();
      const started = await first;
      expect(started.code).toBe(0);
      expect((await readRun(root, "test")).agents).toMatchObject([
        { name: started.stdout.trim(), status: "running" },
      ]);
      // The first monitor needs the state lock to record the agent's end.
      await writeFile(gate, "");
      const one = await completed("test", started);
      expect(one.status).toBe("succeeded");
      const added = await cli([
        ...["task", "add", "--run", "test", "card"],
        ...["--title", "Card", "--owner", "worker"],
      ]);
      expect(added.stderr).toBe("");
      expect(added.code).toBe(0);
      // All of this happened while git still worked for the second dispatch.
      expect((await readRun(root, "test")).agents).toHaveLength(1);
      await held.two.release();
      const two = await completed("test", await second);
      expect(two.status).toBe("succeeded");
      // The second record was added to the state as it was after the preparation.
      expect((await readRun(root, "test")).agents).toMatchObject([
        { name: one.name, status: "succeeded" },
        { name: two.name },
      ]);
    } finally {
      await held.one.release();
      await held.two.release();
    }
  });

  it("starts one agent when two runs dispatch to the same branch at once", async () => {
    launchArgs = [`--fake-gate=${join(root, "release")}`];
    await configure();
    const results = await Promise.all([
      dispatch("feat/task", ["--run", "test"]),
      dispatch("feat/task", ["--run", "other"]),
    ]);
    expect(results.map((result) => result.code).sort()).toEqual([0, 1]);
    expect(results.find((result) => result.code === 1)?.stderr).toContain(
      "already running",
    );
    const runs = await Promise.all(
      ["test", "other"].map((id) => readRunOrEmpty(root, id)),
    );
    expect(runs.flatMap((run) => run.agents)).toHaveLength(1);
  });

  it("refuses without a record when the state changed during the preparation", async () => {
    const finished = await completed(
      "other",
      await dispatch("feat/two", ["--run", "other"]),
    );
    await git("worktree", "remove", "--force", finished.worktree);
    const held = await holdWorktrees(root, "two");
    try {
      const pending = dispatch("feat/two");
      await held.two.started();
      await withRunLock(root, () =>
        writeRun(root, {
          id: "other",
          agents: [
            { ...finished, status: "running", pid: null, monitor_pid: null },
          ],
        }),
      );
      await held.two.release();
      const result = await pending;
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("already running");
      expect((await readRunOrEmpty(root, "test")).agents).toEqual([]);
    } finally {
      await held.two.release();
    }
  });

  it("leaves no record and no lock when the preparation fails", async () => {
    await mkdir(join(root, ".worktree/feat/task"), { recursive: true });
    await writeFile(join(root, ".worktree/feat/task/file"), "in the way");
    const result = await dispatch();
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("already exists");
    expect((await readRunOrEmpty(root, "test")).agents).toEqual([]);
    expect(await readdir(join(root, ".fenrir/runs"))).toEqual([]);
  });

  it("checks the branch name without waiting for a lock", async () => {
    const runs = join(root, ".fenrir/runs");
    await mkdir(join(runs, ".state.lock"), { recursive: true });
    await writeFile(join(runs, ".dispatch.lock"), `${process.pid}\n`);
    const result = await dispatch("feat/bad..name");
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("not a valid branch name");
  });

  it("requires a named run and records it as the current one", async () => {
    const unnamed = await cli([
      "dispatch",
      "--role",
      "worker",
      "--branch",
      "feat/task",
      "--prompt-file",
      join(root, "task.txt"),
    ]);
    expect(unnamed.code).toBe(1);
    expect(unnamed.stderr).toContain("--run");
    await completed("test", await dispatch());
    expect(
      (await readFile(join(root, ".fenrir/runs/.current-run"), "utf8")).trim(),
    ).toBe("test");
  });

  it("sends the bundled packet for a packet role", async () => {
    await configure();
    const file = join(root, ".fenrir/config.yaml");
    await writeFile(
      file,
      (await readFile(file, "utf8")).replace(
        /instructions: worker\.md/,
        "packet: worker",
      ),
    );
    const agent = await completed(
      "packet",
      await dispatch("feat/packet", ["--run", "packet"]),
    );
    const receipt = JSON.parse(
      await readFile(join(agent.worktree, "receipt.json"), "utf8"),
    );
    const packet = await readFile(
      join(bundledSkillDir("fenrir"), "roles", "worker.md"),
      "utf8",
    );
    expect(receipt.stdin).toBe(
      `${packet.trim()}\n\n${await readFile(join(root, "task.txt"), "utf8")}`,
    );
  });

  it.each(["codex", "claude", "agy"])(
    "hands %s a prompt far over the Windows command-line limit on stdin",
    async (kind) => {
      await configure(kind);
      const long = `Task.\n${"filler that the agent ignores. ".repeat(1700)}END`;
      await writeFile(join(root, "task.txt"), long);
      const agent = await completed(
        "big",
        await dispatch(`feat/big-${kind}`, ["--run", "big"]),
      );
      const receipt = JSON.parse(
        await readFile(join(agent.worktree, "receipt.json"), "utf8"),
      );
      const prompt = `Follow the worker instructions.\n\n${long}`;
      expect(prompt.length).toBeGreaterThan(50_000);
      expect(
        kind === "agy"
          ? JSON.parse(receipt.stdin).message.content
          : receipt.stdin,
      ).toBe(prompt);
      expect(receipt.args.join(" ")).not.toContain("filler");
    },
  );

  it("attaches status, commits and diff for a reviewer, and refuses a bad base first", async () => {
    await configure();
    const result = await dispatch("feat/review", [
      "--run",
      "review",
      "--attach-diff",
      "main",
    ]);
    const agent = await completed("review", result);
    const receipt = JSON.parse(
      await readFile(join(agent.worktree, "receipt.json"), "utf8"),
    );
    expect(receipt.stdin).toContain("## Review inputs");
    expect(receipt.stdin).toContain("### Worktree status");
    expect(receipt.stdin).toContain("git diff main...HEAD");
    // The run keeps exactly what was sent, and the log marks the prompt in it.
    const events = await readEvents(root, "review");
    const sent = events.find(
      (event) => event.type === "agent.dispatched",
    )?.sent;
    const messages = join(root, ".fenrir/runs/review/messages");
    const kept = await readFile(join(messages, sent?.file ?? ""), "utf8");
    expect(kept).toBe(receipt.stdin);
    const prompt = await readFile(join(root, "task.txt"), "utf8");
    expect(kept.slice(sent?.start, sent?.end)).toBe(prompt);
    expect(sent).toMatchObject({ excerpt: prompt, chars: prompt.length });
    const reply = events.find((event) => event.type === "agent.exited")?.reply;
    expect(await readFile(join(messages, reply?.file ?? ""), "utf8")).toBe(
      reply?.excerpt,
    );
    // Nothing but the fake agent's own receipt was written to the worktree.
    expect(
      (await git("-C", agent.worktree, "status", "--short")).stdout.trim(),
    ).toBe("?? receipt.json");

    for (const base of ["--output=x", "no-such-branch"]) {
      const refused = await dispatch("feat/refused", [
        "--run",
        "refused",
        "--attach-diff",
        base,
      ]);
      expect(refused.code).toBe(1);
      expect(refused.stderr).toContain("--attach-diff");
    }
    await expect(readRun(root, "refused")).rejects.toThrow();
  });

  it("records the exit of an agent that quits without reading its prompt", async () => {
    launchArgs = ["--fake-ignore-stdin"];
    await configure();
    // Larger than a pipe buffer, so writing it meets the closed pipe.
    await writeFile(join(root, "task.txt"), "x".repeat(1024 * 1024));
    const agent = await completed(
      "early",
      await dispatch("feat/early", ["--run", "early"]),
    );
    expect(agent.exit_code).toBe(0);
    expect(agent.ended_at).not.toBeNull();
  });

  it("leaves what Git tracks to the project", async () => {
    const before = await readFile(join(root, ".git/info/exclude"), "utf8");
    await completed("local", await dispatch("feat/task", ["--run", "local"]));
    expect(await readFile(join(root, ".git/info/exclude"), "utf8")).toBe(
      before,
    );
    const visible = await git(
      "ls-files",
      "--others",
      "--exclude-standard",
      ".fenrir",
    );
    expect(visible.stdout).toContain(".fenrir/runs/local/run.json");
    expect(visible.stdout).toContain(".fenrir/runs/local/events.jsonl");
    expect(visible.stdout).not.toContain(".gitignore");
  });

  it("records lifecycle, activity and the task of every attempt in the event log", async () => {
    const added = await cli([
      "task",
      "add",
      "card",
      "--run",
      "events",
      "--title",
      "Parsers",
      "--owner",
      "worker",
    ]);
    expect(added.code).toBe(0);
    const first = await completed(
      "events",
      await dispatch("feat/task", ["--run", "events", "--task", "card"]),
    );
    expect(first).toMatchObject({ attempt: 1, task: "card" });
    expect((await cli(["watch", "--run", "events"])).code).toBe(0);
    const lifecycle = (await readEvents(root, "events"))
      .filter((event) => event.source !== "host")
      .map((event) => event.type);
    expect(lifecycle[0]).toBe("agent.dispatched");
    expect(lifecycle.slice(1, 3)).toEqual(["agent.started", "agent.session"]);
    expect(lifecycle.slice(3, -2)).not.toHaveLength(0);
    expect(new Set(lifecycle.slice(3, -2))).toEqual(
      new Set(["agent.activity", "agent.usage"]),
    );
    expect(lifecycle.slice(-2)).toEqual(["agent.exited", "agent.reported"]);
    await expectLifecycle(root, "events", first.name);

    const second = await completed(
      "events",
      await dispatch("feat/task", ["--run", "events", "--resume", first.name]),
    );
    expect(second).toMatchObject({ attempt: 2, task: "card" });
    await expectLifecycle(root, "events", first.name, 2);
    // Codex reports session totals; each attempt keeps only its own usage.
    const usage = (attempt: number) =>
      readEvents(root, "events").then((events) =>
        events.flatMap((event) =>
          event.type === "agent.usage" && event.attempt === attempt
            ? [event.usage]
            : [],
        ),
      );
    expect((await usage(1)).at(-1)).toEqual({
      input_tokens: 100,
      cached_input_tokens: 40,
      output_tokens: 10,
    });
    expect((await usage(2)).at(-1)).toEqual({
      input_tokens: 150,
      cached_input_tokens: 60,
      output_tokens: 20,
    });
    const status = JSON.parse(
      (await cli(["status", "--run", "events", "--json"])).stdout,
    );
    expect(status.agents[0]).toMatchObject({ model: null });
    expect(status.agents[0].usage).toEqual((await usage(2)).at(-1));
    expect(status.usage).toEqual({
      input_tokens: 250,
      cached_input_tokens: 100,
      output_tokens: 30,
    });
    const text = (await cli(["status", "--run", "events"])).stdout.split("\n");
    const [header = "", row = ""] = text.slice(1, 3);
    expect(header.split("\t")).toEqual([
      "AGENT",
      "ROLE",
      "KIND",
      "MODEL",
      "STATUS",
      "ELAPSED",
      "TOKENS",
      "EXIT CODE",
      "LOG",
    ]);
    expect(row.split("\t")).toHaveLength(9);
    expect(row.split("\t").slice(3, 4)).toEqual(["vendor default"]);
    expect(row.split("\t")[6]).toBe("in 150 out 20");
    expect(text).toContain("Usage: in 250 out 30");
    const dispatched = (await readEvents(root, "events")).filter(
      (event) => event.type === "agent.dispatched",
    );
    expect(dispatched.at(-1)).toMatchObject({
      agent: first.name,
      attempt: 2,
      task: "card",
      resumed: true,
    });
    const state = JSON.parse(
      (await cli(["status", "--run", "events", "--json"])).stdout,
    );
    expect(state.tasks).toMatchObject([
      {
        id: "card",
        status: "checking",
        attempts: [{ attempt: 1 }, { attempt: 2 }],
      },
    ]);

    const other = await cli([
      "task",
      "add",
      "other",
      "--run",
      "events",
      "--title",
      "Other",
      "--owner",
      "host",
    ]);
    expect(other.code).toBe(0);
    const moved = await dispatch("feat/task", [
      "--run",
      "events",
      "--resume",
      first.name,
      "--task",
      "other",
    ]);
    expect(moved.code).toBe(1);
    expect(moved.stderr).toContain("stays on its task");
    const unknown = await dispatch("feat/next", [
      "--run",
      "events",
      "--task",
      "nope",
    ]);
    expect(unknown.code).toBe(1);
    expect(unknown.stderr).toContain("fenrir task add");
  });

  it("resumes a finished worker task after a review sends it back", async () => {
    for (const [id, title, owner, after] of [
      ["card-1", "Card", "worker", []],
      ["review-1", "Review one", "host", ["card-1"]],
      ["review-2", "Review two", "host", ["review-1", "card-1"]],
    ] as const) {
      const added = await cli([
        "task",
        "add",
        id,
        "--run",
        "share",
        "--title",
        title,
        "--owner",
        owner,
        ...after.flatMap((dependency) => ["--after", dependency]),
      ]);
      expect(added.code).toBe(0);
      expect(added.stderr).toBe("");
    }
    const planned = JSON.parse(
      (await cli(["status", "--run", "share", "--json"])).stdout,
    );
    expect(planned.tasks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "card-1", status: "ready" }),
        expect.objectContaining({ id: "review-1", status: "planned" }),
        expect.objectContaining({ id: "review-2", status: "planned" }),
      ]),
    );

    const first = await completed(
      "share",
      await dispatch("feat/task", ["--run", "share", "--task", "card-1"]),
    );
    expect(first).toMatchObject({ attempt: 1, task: "card-1" });
    const checked = JSON.parse(
      (await cli(["status", "--run", "share", "--json"])).stdout,
    );
    const checkedCard = checked.tasks.find(
      (task: { id: string }) => task.id === "card-1",
    );
    expect(checkedCard).toMatchObject({ id: "card-1", status: "checking" });
    expect(
      checkedCard.attempts.map(
        (attempt: { attempt: number }) => attempt.attempt,
      ),
    ).toEqual([1]);

    const cardDone = await cli([
      "task",
      "set",
      "card-1",
      "done",
      "--run",
      "share",
    ]);
    expect(cardDone.code).toBe(0);
    const reviewOne = await cli([
      "task",
      "set",
      "review-1",
      "done",
      "--run",
      "share",
      "--verdict",
      "needs_changes",
      "--note",
      "Fix the parser edge case.",
    ]);
    expect(reviewOne.code).toBe(0);
    const refusedBeforeRework = await cli(["mark", "merge", "--run", "share"]);
    expect(refusedBeforeRework.code).toBe(1);
    expect(refusedBeforeRework.stderr).toContain("asked for changes");

    const sentBack = await cli([
      "task",
      "set",
      "card-1",
      "rework",
      "--run",
      "share",
      "--by",
      "review-1",
      "--note",
      "Address the review finding.",
    ]);
    expect(sentBack.code).toBe(0);
    const resumed = await completed(
      "share",
      await dispatch(
        "feat/task",
        ["--run", "share", "--resume", first.name],
        first.worktree,
      ),
    );
    expect(resumed).toMatchObject({
      name: first.name,
      session_id: first.session_id,
      attempt: 2,
      task: "card-1",
    });
    const afterResume = JSON.parse(
      (await cli(["status", "--run", "share", "--json"])).stdout,
    );
    const resumedCard = afterResume.tasks.find(
      (task: { id: string }) => task.id === "card-1",
    );
    expect(resumedCard).toMatchObject({ id: "card-1", status: "checking" });
    expect(
      resumedCard.attempts.map(
        (attempt: { attempt: number }) => attempt.attempt,
      ),
    ).toEqual([1, 2]);
    expect(
      afterResume.tasks.find((task: { id: string }) => task.id === "review-2"),
    ).toMatchObject({ status: "planned" });
    expect(
      (await readEvents(root, "share")).filter(
        (event) =>
          event.type === "agent.dispatched" && event.agent === first.name,
      ),
    ).toMatchObject([
      { task: "card-1", attempt: 1 },
      { task: "card-1", attempt: 2, resumed: true },
    ]);

    const completedCard = await cli([
      "task",
      "set",
      "card-1",
      "done",
      "--run",
      "share",
    ]);
    expect(completedCard.code).toBe(0);
    const reviewReady = JSON.parse(
      (await cli(["status", "--run", "share", "--json"])).stdout,
    );
    const doneCard = reviewReady.tasks.find(
      (task: { id: string }) => task.id === "card-1",
    );
    expect(doneCard).toMatchObject({ id: "card-1", status: "done" });
    expect(
      doneCard.attempts.map((attempt: { attempt: number }) => attempt.attempt),
    ).toEqual([1, 2]);
    expect(
      reviewReady.tasks.find((task: { id: string }) => task.id === "review-2"),
    ).toMatchObject({ status: "ready" });
    const refusedAfterRework = await cli(["mark", "merge", "--run", "share"]);
    expect(refusedAfterRework.code).toBe(1);
    expect(refusedAfterRework.stderr).toContain("asked for changes");

    const reviewTwo = await cli([
      "task",
      "set",
      "review-2",
      "done",
      "--run",
      "share",
      "--verdict",
      "passed",
    ]);
    expect(reviewTwo.code).toBe(0);
    const merged = await cli(["mark", "merge", "--run", "share"]);
    expect(merged.code).toBe(0);
  });

  it.each(["codex", "claude", "agy"])(
    "records %s activity through the monitor",
    async (kind) => {
      await configure(kind);
      const agent = await completed(
        "kinds",
        await dispatch("feat/task", ["--run", "kinds"]),
      );
      expect(agent.status).toBe("succeeded");
      await expectLifecycle(root, "kinds", agent.name);
      const commands = (await readEvents(root, "kinds")).filter(
        (event) =>
          event.type === "agent.activity" &&
          event.kind === "command" &&
          event.summary.includes("git status"),
      );
      expect(commands.length).toBeGreaterThan(0);
      const events = await readEvents(root, "kinds");
      const usage = events.flatMap((event) =>
        event.type === "agent.usage" ? [event.usage] : [],
      );
      expect(usage.at(-1)).toEqual(
        {
          codex: {
            input_tokens: 100,
            cached_input_tokens: 40,
            output_tokens: 10,
          },
          claude: {
            input_tokens: 20,
            cached_input_tokens: 15,
            output_tokens: 4,
            context_used: 20,
            cost: { amount: 0.1, currency: "USD" },
          },
          agy: {
            input_tokens: 70,
            cached_input_tokens: 20,
            output_tokens: 5,
            reasoning_tokens: 2,
          },
        }[kind],
      );
      expect(
        events.flatMap((event) =>
          event.type === "agent.model" ? [event.model] : [],
        ),
      ).toEqual(kind === "claude" ? ["fake-model"] : []);
    },
  );

  it.each(["codex", "claude", "agy"])(
    "passes the role's model to %s and records it on dispatch",
    async (kind) => {
      await configure(kind, "claude", "model-x");
      const agent = await completed(
        "models",
        await dispatch("feat/task", ["--run", "models"]),
      );
      expect(agent.model).toBe("model-x");
      const receipt = JSON.parse(
        await readFile(join(agent.worktree, "receipt.json"), "utf8"),
      );
      const flag = kind === "codex" ? "-m" : "--model";
      expect(receipt.args[receipt.args.indexOf(flag) + 1]).toBe("model-x");
      const dispatched = (await readEvents(root, "models")).find(
        (event) => event.type === "agent.dispatched",
      );
      expect(dispatched).toMatchObject({ model: "model-x" });
    },
  );

  it.each([
    ["--fake-fail", 7],
    ["--fake-malformed", 0],
    ["--fake-signal", signalExitCode],
  ] as const)(
    "records failures and actual exit codes (%s)",
    async (flag, code) => {
      launchArgs = [flag];
      await configure();
      const agent = await completed(
        "test",
        await dispatch("feat/task", ["--run", "test"]),
      );
      expect(agent.status).toBe("failed");
      expect(agent.exit_code).toBe(code);
    },
  );

  it("records startup failure and reports a missing binary without hanging", async () => {
    command = join(root, "missing");
    await configure();
    const result = await dispatch("feat/task", ["--run", "test"]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("ENOENT");
    const run = await readRun(root, "test");
    expect(run.agents[0]?.status).toBe("failed");
    expect(await readFile(run.agents[0]?.log ?? "", "utf8")).toContain(
      "ENOENT",
    );
    const name = run.agents[0]?.name ?? "";
    expect(await expectLifecycle(root, "test", name)).toEqual([
      "agent.dispatched",
      "agent.exited",
    ]);
  });

  it("dispatches while another run has only host records", async () => {
    const marked = await cli(["mark", "plan", "--run", "planning"]);
    expect(marked.code).toBe(0);
    const agent = await completed(
      "busy",
      await dispatch("feat/task", ["--run", "busy"]),
    );
    expect(agent.status).toBe("succeeded");
    const shown = await cli(["status", "--run", "planning", "--json"]);
    expect(JSON.parse(shown.stdout)).toEqual({ run: "planning", agents: [] });
  });

  it("orders agent.reported after agent.exited when watch runs during the agent", async () => {
    const gate = join(root, "release");
    launchArgs = [`--fake-gate=${gate}`];
    await configure();
    const result = await dispatch("feat/task", ["--run", "live"]);
    const name = result.stdout.trim();
    await waitFor("live", name, (agent) => !!agent.session_id);
    const watching = cli([
      "watch",
      "--run",
      "live",
      "--timeout",
      withinSeconds(0.5),
    ]);
    await writeFile(gate, "");
    const watched = await watching;
    expect(watched.code).toBe(0);
    const types = await expectLifecycle(root, "live", name);
    expect(types.slice(-2)).toEqual(["agent.exited", "agent.reported"]);
  });

  it("reports a failed dispatch record without inventing an exit", async () => {
    await mkdir(join(root, ".fenrir/runs/unlogged/events.jsonl"), {
      recursive: true,
    });
    const result = await dispatch("feat/task", ["--run", "unlogged"]);
    expect(result.code).toBe(1);
    expect(result.stderr).not.toContain("could not record the failed start");
    expect((await readRun(root, "unlogged")).agents[0]?.status).toBe("failed");
  });

  it("keeps the agent and the watch result when the event log cannot be written", async () => {
    const gate = join(root, "release");
    launchArgs = [`--fake-gate=${gate}`];
    await configure();
    const result = await dispatch("feat/task", ["--run", "blocked"]);
    const name = result.stdout.trim();
    await waitFor("blocked", name, (agent) => !!agent.session_id);
    // A directory where the log should be: every later append fails.
    const log = join(root, ".fenrir/runs/blocked/events.jsonl");
    await rm(log);
    await mkdir(log);
    await writeFile(gate, "");
    const agent = await completed("blocked", result);
    expect(agent.status).toBe("succeeded");
    expect(await readFile(agent.log, "utf8")).toContain(
      "fenrir: event log write failed",
    );
    const watched = await cli(["watch", "--run", "blocked"]);
    expect(watched.code).toBe(0);
    expect(JSON.parse(watched.stdout)).toMatchObject({
      agent: name,
      status: "succeeded",
    });
    expect(watched.stderr).toContain("fenrir: event log write failed");
  });

  it("rejects overlapping agents in a worktree, including across runs", async () => {
    launchArgs = [`--fake-gate=${join(root, "release")}`];
    await configure();
    const first = await dispatch("feat/task", ["--run", "test"]);
    expect(first.code).toBe(0);
    expect(
      (
        await dispatch("feat/task", [
          "--run",
          "test",
          "--resume",
          first.stdout.trim(),
        ])
      ).stderr,
    ).toContain("still running");
    expect((await dispatch("feat/task", ["--run", "other"])).stderr).toContain(
      "already running",
    );
  });

  it("rejects resume without a session id or with a different role, kind or branch", async () => {
    launchArgs = ["--fake-no-session"];
    await configure();
    const first = await completed(
      "test",
      await dispatch("feat/task", ["--run", "test"]),
    );
    expect(
      (await dispatch("feat/task", ["--resume", first.name])).stderr,
    ).toContain("no session id");
    launchArgs = [];
    await configure();
    const second = await completed("test", await dispatch());
    expect(
      (await dispatch("feat/other", ["--resume", second.name])).stderr,
    ).toContain("original worktree");
    await configure("claude");
    expect(
      (await dispatch("feat/task", ["--resume", second.name])).stderr,
    ).toContain("original role and agent kind");
  });

  it.each([
    [["--run", "../escape"], "Invalid run or agent id"],
    [["--resume", "unknown"], "Unknown agent"],
    [["--role", "missing"], "Unknown role"],
    [["--branch", "../escape"], "project-relative path"],
    [["--prompt-file", "missing.txt"], "ENOENT"],
  ])(
    "returns exit 1 for invalid dispatch input (%j)",
    async (extra, message) => {
      const result = await dispatch("feat/task", extra);
      expect(result.code).toBe(1);
      expect(result.stderr).toContain(message);
      expect(result.stdout).toBe("");
    },
  );

  it("reports absent runs and refuses corrupt state", async () => {
    expect((await cli(["status"])).stdout).toContain("No runs yet");
    expect(JSON.parse((await cli(["status", "--json"])).stdout)).toEqual({
      run: null,
      agents: [],
    });
    expect((await cli(["status", "--run", "missing"])).code).toBe(1);
    await completed("test", await dispatch("feat/task", ["--run", "test"]));
    await writeFile(join(root, ".fenrir/runs/test/run.json"), "{broken");
    expect((await cli(["status"])).stderr).toContain("Cannot read run");
    expect((await dispatch()).stderr).toContain("Cannot read run");
  });

  it("watches from a restarted host in a linked worktree and reports within ten seconds", async () => {
    const gate = join(root, "release");
    launchArgs = [`--fake-gate=${gate}`];
    await configure();
    const result = await dispatch("feat/task", ["--run", "test"]);
    expect(result.code).toBe(0);
    const agent = await waitFor(
      "test",
      result.stdout.trim(),
      (entry) => !!entry.session_id,
    );
    // A new CLI process has no in-memory relationship with dispatch or its child.
    let returned = false;
    const watching = cli(
      ["watch", "--run", "test", "--timeout", "15"],
      agent.worktree,
    ).then((value) => {
      returned = true;
      return value;
    });
    await setTimeout(500);
    expect(returned).toBe(false);
    const ended = Date.now();
    await writeFile(gate, "");
    const event = await watching;
    expect(Date.now() - ended).toBeLessThan(10_000);
    expect(event.code).toBe(0);
    expect(event.stderr).toBe("");
    expect(event.stdout.trim().split("\n")).toHaveLength(1);
    expect(JSON.parse(event.stdout)).toEqual({
      run: "test",
      agent: agent.name,
      role: "worker",
      kind: "codex",
      exit_code: 0,
      status: "succeeded",
      session_id: "fake-session",
      final_message_file: agent.final_message_file,
      log: agent.log,
    });
    const stored = (await readRun(root, "test")).agents[0];
    expect(stored?.reported_at).not.toBeNull();
    expect(stored?.status).toBe("succeeded");
    expect(await readFile(agent.final_message_file, "utf8")).toBe("completed");
    const again = await cli(["watch", "--run", "test"]);
    expect(again.code).toBe(0);
    expect(again.stdout).toContain("No agents running or unreported");
  });

  it("returns an already completed event immediately, without requiring config", async () => {
    const agent = await completed(
      "test",
      await dispatch("feat/task", ["--run", "test"]),
    );
    await rm(join(root, ".fenrir/config.yaml"));
    const result = await cli(["watch", "--run", "test", "--timeout", "0"]);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout).agent).toBe(agent.name);
  });

  it("returns when any agent finishes while another agent remains running", async () => {
    const gate = join(root, "release");
    launchArgs = [`--fake-gate=${gate}`];
    await configure();
    const slow = await dispatch("feat/slow", ["--run", "test"]);
    expect(slow.code).toBe(0);
    launchArgs = [];
    await configure();
    const fast = await completed(
      "test",
      await dispatch("feat/fast", ["--run", "test"]),
    );
    const event = await cli(["watch", "--run", "test", "--timeout", "0"]);
    expect(event.code).toBe(0);
    expect(JSON.parse(event.stdout).agent).toBe(fast.name);
    expect(
      (await readRun(root, "test")).agents.find(
        (agent) => agent.name === slow.stdout.trim(),
      )?.status,
    ).toBe("running");
    await writeFile(gate, "");
    expect(
      JSON.parse((await cli(["watch", "--run", "test"])).stdout).agent,
    ).toBe(slow.stdout.trim());
  });

  it.each([
    ["--fake-fail", 7],
    ["--fake-malformed", 0],
    ["--fake-signal", signalExitCode],
  ] as const)(
    "returns exit 2 and preserves failed agent exit code (%s)",
    async (flag, code) => {
      launchArgs = [flag];
      await configure();
      await completed("test", await dispatch("feat/task", ["--run", "test"]));
      const result = await cli(["watch", "--run", "test"]);
      expect(result.code).toBe(2);
      expect(result.stderr).toBe("");
      expect(JSON.parse(result.stdout)).toMatchObject({
        status: "failed",
        exit_code: code,
      });
    },
  );

  it("times out without consuming an event and can watch it later", async () => {
    const gate = join(root, "release");
    launchArgs = [`--fake-gate=${gate}`];
    await configure();
    const result = await dispatch("feat/task", ["--run", "test"]);
    expect(result.code).toBe(0);
    const timeout = await cli([
      "watch",
      "--run",
      "test",
      "--timeout",
      withinSeconds(0.05),
    ]);
    expect(timeout.code).toBe(3);
    expect(timeout.stdout).toBe("");
    expect(timeout.stderr).toContain("Timed out");
    const running = (await readRun(root, "test")).agents[0];
    expect(running?.status).toBe("running");
    expect(running?.reported_at).toBeNull();
    await writeFile(gate, "");
    expect((await cli(["watch", "--run", "test"])).code).toBe(0);
  });

  it.each(["still running", "late completion", "zero timeout"] as const)(
    "honors the watch deadline under lock contention (%s)",
    async (scenario) => {
      await completed("test", await dispatch("feat/task", ["--run", "test"]));
      const finished = await readRun(root, "test");
      if (scenario !== "zero timeout") {
        const running = structuredClone(finished);
        Object.assign(running.agents[0] as AgentRecord, {
          status: "running",
          ended_at: null,
          exit_code: null,
          pid: process.pid,
          monitor_pid: process.pid,
        });
        await withRunLock(root, () => writeRun(root, running));
      }
      let released = false;
      let release = () => {};
      const watchReturned = new Promise<void>((resolve) => {
        release = resolve;
      });
      const fallback = globalThis.setTimeout(() => release(), within(0.5));
      let holder = Promise.resolve();
      // The monitor may still hold the lock just after it recorded the exit,
      // so wait for the lock instead of creating its directory.
      await new Promise<void>((held, failed) => {
        holder = withRunLock(root, async () => {
          held();
          await watchReturned;
          if (scenario === "late completion") await writeRun(root, finished);
        }).finally(() => {
          released = true;
        });
        holder.catch(failed);
      });
      try {
        const result = await watch(
          { run: "test", timeout: scenario === "zero timeout" ? "0" : "0.1" },
          root,
        );
        expect(result.code).toBe(3);
        expect(result.message).toContain("Timed out");
        expect(released).toBe(false);
        expect((await readRun(root, "test")).agents[0]?.reported_at).toBeNull();
      } finally {
        globalThis.clearTimeout(fallback);
        release();
        await holder;
        if (scenario === "still running") {
          // Restore the real fake-agent completion even if a regression fails assertions.
          await withRunLock(root, () => writeRun(root, finished));
        }
      }
      expect((await readRun(root, "test")).agents[0]?.reported_at).toBeNull();
      if (scenario !== "still running") {
        const later = await cli(["watch", "--run", "test", "--timeout", "0"]);
        expect(later.code).toBe(0);
        expect(JSON.parse(later.stdout).agent).toBe(finished.agents[0]?.name);
      }
    },
  );

  it("claims distinct events across concurrent watchers and resets reporting on resume", async () => {
    const first = await completed(
      "test",
      await dispatch("feat/one", ["--run", "test"]),
    );
    const second = await completed(
      "test",
      await dispatch("feat/two", ["--run", "test"]),
    );
    const results = await Promise.all([
      cli(["watch", "--run", "test"]),
      cli(["watch", "--run", "test"]),
    ]);
    expect(results.map((result) => result.code)).toEqual([0, 0]);
    expect(
      new Set(results.map((result) => JSON.parse(result.stdout).agent)),
    ).toEqual(new Set([first.name, second.name]));
    const resumed = await completed(
      "test",
      await dispatch("feat/one", ["--resume", first.name]),
    );
    expect(resumed.reported_at).toBeNull();
    const event = JSON.parse((await cli(["watch", "--run", "test"])).stdout);
    expect(event.agent).toBe(first.name);
    expect(event.final_message_file).toBe(resumed.final_message_file);
    expect((await cli(["watch", "--run", "test"])).stdout).toContain(
      "No agents running or unreported",
    );
  });

  it("recovers stale running state when both the fake agent and monitor disappear", async () => {
    launchArgs = [`--fake-gate=${join(root, "release")}`];
    await configure();
    const result = await dispatch("feat/task", ["--run", "test"]);
    const agent = await waitFor(
      "test",
      result.stdout.trim(),
      (entry) => !!entry.session_id,
    );
    expect(agent.monitor_pid).toBeGreaterThan(0);
    await withRunLock(root, async () => {});
    process.kill(agent.monitor_pid as number, "SIGKILL");
    process.kill(agent.pid as number, "SIGKILL");
    const recovered = await cli([
      "watch",
      "--run",
      "test",
      "--timeout",
      withinSeconds(0.5),
    ]);
    expect(recovered.code).toBe(2);
    expect(JSON.parse(recovered.stdout)).toMatchObject({
      agent: agent.name,
      status: "failed",
      exit_code: null,
    });
    expect(await readFile(agent.final_message_file, "utf8")).toContain(
      "without recording completion",
    );
    expect((await readRun(root, "test")).agents[0]?.ended_at).not.toBeNull();
    expect(
      (await readEvents(root, "test")).filter(
        (event) => event.type === "agent.exited",
      ),
    ).toMatchObject([{ agent: agent.name, recovered: true, exit_code: null }]);
  });

  it("reads legacy run state and immediately reports an empty run", async () => {
    const agent = await completed(
      "test",
      await dispatch("feat/task", ["--run", "test"]),
    );
    const file = join(root, ".fenrir/runs/test/run.json");
    const legacy = JSON.parse(await readFile(file, "utf8"));
    delete legacy.agents[0].reported_at;
    delete legacy.agents[0].monitor_pid;
    await writeFile(file, JSON.stringify(legacy));
    expect(
      JSON.parse((await cli(["watch", "--run", "test"])).stdout).agent,
    ).toBe(agent.name);
    await writeFile(file, JSON.stringify({ id: "test", agents: [] }));
    const empty = await cli(["watch", "--run", "test"]);
    expect(empty.code).toBe(0);
    expect(empty.stdout).toContain("No agents running or unreported");
  });

  it("recovers legacy state with a null pid left behind during startup", async () => {
    await completed("test", await dispatch("feat/task", ["--run", "test"]));
    const file = join(root, ".fenrir/runs/test/run.json");
    const legacy = JSON.parse(await readFile(file, "utf8"));
    Object.assign(legacy.agents[0], {
      status: "running",
      pid: null,
      exit_code: null,
      ended_at: null,
      started_at: new Date(Date.now() - 20_000).toISOString(),
    });
    delete legacy.agents[0].reported_at;
    delete legacy.agents[0].monitor_pid;
    await writeFile(file, JSON.stringify(legacy));
    const recovered = await cli([
      "watch",
      "--run",
      "test",
      "--timeout",
      withinSeconds(0.5),
    ]);
    expect(recovered.code).toBe(2);
    expect(JSON.parse(recovered.stdout)).toMatchObject({
      status: "failed",
      exit_code: null,
    });
  });

  it("handles an unnamed run, missing explicit runs, invalid ids and corrupt state", async () => {
    const unnamed = await cli(["watch"]);
    expect(unnamed.code).toBe(1);
    expect(unnamed.stderr).toContain("--run");
    expect((await cli(["watch", "--run", "missing"])).code).toBe(1);
    expect((await cli(["watch", "--run", "../escape"])).code).toBe(1);
    await completed("test", await dispatch("feat/task", ["--run", "test"]));
    await writeFile(join(root, ".fenrir/runs/test/run.json"), "{broken");
    const corrupt = await cli(["watch", "--run", "test"]);
    expect(corrupt.code).toBe(1);
    expect(corrupt.stderr).toContain("Cannot read run");
  });

  it.each(["-1", "NaN", "Infinity", "", "1e309"])(
    "rejects invalid watch timeout %j",
    async (timeout) => {
      const result = await cli([
        "watch",
        "--run",
        "test",
        "--timeout",
        timeout,
      ]);
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("Invalid timeout");
      expect(result.stdout).toBe("");
    },
  );
});
