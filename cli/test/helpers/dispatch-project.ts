import {
  chmod,
  copyFile,
  mkdir,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, expect, vi } from "vitest";
import { stringify } from "yaml";
import { type DispatchOptions, dispatch } from "../../src/commands/dispatch.js";
import { readEvents } from "../../src/events/log.js";
import { PROJECT_ENV, RUN_ENV } from "../../src/run/select.js";
import { type AgentRecord, git, readRun } from "../../src/run/store.js";
import { type CliResult, cli } from "./cli.js";
import { createRepoTemplate, type RepoTemplate } from "./git-repo.js";
import { windows } from "./platform.js";
import { within } from "./timing.js";

// Windows has no signals: a killed process exits with code 1, not null.
export const signalExitCode = windows ? 1 : null;
const fixture = fileURLToPath(
  new URL("../fixtures/fake-agent.cjs", import.meta.url),
);

/** A git project whose agents are the fake adapter; new for every test. */
export interface DispatchProject {
  root: string;
  /** The agent command and its launch arguments; `configure` writes them. */
  command: string;
  launchArgs: string[];
  configure(
    worker?: string,
    reviewer?: string,
    model?: string,
    effort?: string,
  ): Promise<void>;
  /** Runs the CLI as a process of its own. */
  cli(args: string[], cwd?: string): Promise<CliResult>;
  /** Arguments of `fenrir dispatch` for `cli`; `extra` comes last and wins. */
  dispatchArgs(branch?: string, extra?: string[]): string[];
  /** Calls the dispatch command in this process; returns the agent's name. */
  dispatch(options?: Partial<DispatchOptions>, cwd?: string): Promise<string>;
  waitFor(
    run: string,
    name: string,
    predicate: (agent: AgentRecord) => boolean,
  ): Promise<AgentRecord>;
  /** Waits until the agent has ended, successfully or not. */
  completed(run: string, name: string): Promise<AgentRecord>;
  git(...args: string[]): Promise<{ stdout: string; stderr: string }>;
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

async function stopAgents(root: string): Promise<void> {
  const runs = await readdir(join(root, ".fenrir/runs")).catch(() => []);
  for (const id of runs) {
    const run = await readRun(root, id).catch(() => null);
    for (const agent of run?.agents ?? []) {
      if (agent.status !== "running" || !agent.pid) continue;
      try {
        process.kill(agent.pid, "SIGTERM");
      } catch {}
      const deadline = Date.now() + within(0.2);
      while (isAlive(agent.monitor_pid) && Date.now() < deadline) {
        const current = await readRun(root, id).catch(() => null);
        if (
          current?.agents.find((entry) => entry.name === agent.name)?.status !==
          "running"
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

/**
 * Registers the hooks that give every test of the calling `describe` a fresh
 * project, and stop its agents afterwards. The returned object always stands
 * for the current test's project.
 */
export function setupDispatchProject(): DispatchProject {
  let template: RepoTemplate | undefined;

  const project: DispatchProject = {
    root: "",
    command: "",
    launchArgs: [],
    async configure(worker = "codex", reviewer = "claude", model, effort) {
      await writeFile(
        join(project.root, ".fenrir/config.yaml"),
        stringify({
          roles: {
            worker: {
              kind: worker,
              instructions: "worker.md",
              launch_args: project.launchArgs,
              ...(model ? { model } : {}),
              ...(effort ? { effort } : {}),
            },
            reviewer: {
              kind: reviewer,
              instructions: "worker.md",
              launch_args: project.launchArgs,
            },
          },
          plan_partner: "reviewer",
          review: { role: "reviewer", max_cycles: 2 },
          agents: Object.fromEntries(
            ["codex", "claude", "agy"].map((kind) => [
              kind,
              { command: project.command },
            ]),
          ),
        }),
      );
    },
    cli: (args, cwd = project.root) => cli(args, cwd),
    dispatchArgs: (branch = "feat/task", extra = []) => [
      "dispatch",
      "--role",
      "worker",
      "--branch",
      branch,
      "--prompt-file",
      join(project.root, "task.txt"),
      ...(extra.includes("--run") ? [] : ["--run", "test"]),
      ...extra,
    ],
    dispatch: (options = {}, cwd = project.root) =>
      dispatch(
        {
          role: "worker",
          branch: "feat/task",
          promptFile: join(project.root, "task.txt"),
          run: "test",
          ...options,
        },
        cwd,
      ),
    async waitFor(id, name, predicate) {
      const deadline = Date.now() + within(0.4);
      for (;;) {
        const run = await readRun(project.root, id);
        const agent = run.agents.find((entry) => entry.name === name);
        if (agent && predicate(agent)) return agent;
        if (Date.now() >= deadline)
          throw new Error(
            `Timed out waiting for ${name}: ${JSON.stringify(agent)}`,
          );
        await setTimeout(20);
      }
    },
    completed: (run, name) =>
      project.waitFor(run, name, (agent) => agent.status !== "running"),
    git: (...args) => git("git", args, { cwd: project.root }),
  };

  beforeAll(async () => {
    template = await createRepoTemplate({
      files: { "worker.md": "Follow the worker instructions." },
      setup: async (directory) => {
        const command = join(directory, "fake adapter.cjs");
        await copyFile(fixture, command);
        await chmod(command, 0o755);
        await mkdir(join(directory, ".fenrir"));
        await writeFile(
          join(directory, "task.txt"),
          "Task with spaces, 'quotes', $(touch injected), and `backticks`.",
        );
      },
    });
  });

  beforeEach(async () => {
    // Set when the tests themselves run inside a managed host.
    vi.stubEnv(RUN_ENV, undefined);
    vi.stubEnv(PROJECT_ENV, undefined);
    if (!template) throw new Error("The project template was not created.");
    project.root = await template.copy("fenrir-dispatch");
    project.command = join(project.root, "fake adapter.cjs");
    project.launchArgs = [];
    await project.configure();
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    const { root } = project;
    // Empty when the copy failed: never clean up relative to the working directory.
    if (!root) return;
    project.root = "";
    await stopAgents(root);
    // Windows cannot remove a directory while an exiting monitor still has
    // its cwd there; retry instead of racing the monitor's exit.
    await rm(root, {
      recursive: true,
      force: true,
      maxRetries: 20,
      retryDelay: 100,
    });
  });

  afterAll(async () => {
    await template?.dispose();
  });

  return project;
}

/**
 * Lifecycle of one attempt in the event log: dispatched first, then at most
 * one start, at most one session, activity, and exactly one exit, in order.
 * Returns the attempt's event types for further checks.
 */
export async function expectLifecycle(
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
