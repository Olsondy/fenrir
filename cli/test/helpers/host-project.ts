import { execFile } from "node:child_process";
import {
  chmod,
  copyFile,
  mkdir,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, afterEach, beforeAll, beforeEach, expect, vi } from "vitest";
import { stringify } from "yaml";
import {
  type HostEvent,
  hostAnswer,
  hostStart,
  hostStop,
  hostWait,
} from "../../src/commands/host.js";
import type { RunLevel } from "../../src/events/schema.js";
import { isFinished, readHost } from "../../src/host/state.js";
import { PROJECT_ENV, RUN_ENV } from "../../src/run/select.js";
import { readRunOrEmpty } from "../../src/run/store.js";
import { fenrirCliCommand } from "./cli.js";
import { createRepoTemplate, type RepoTemplate } from "./git-repo.js";
import { testTimeoutMs, within, withinSeconds } from "./timing.js";

const exec = promisify(execFile);
const fakeAgent = fileURLToPath(
  new URL("../fixtures/fake-agent.cjs", import.meta.url),
);
const fakeHost = fileURLToPath(
  new URL("../fixtures/fake-host.cjs", import.meta.url),
);

export function setupHostProject(budget = testTimeoutMs) {
  const project = {
    root: "",
    launchArgs: [] as string[],
    roleHome: undefined as string | undefined,
    maxOpen: undefined as number | undefined,
    async configure(
      settings: {
        model?: string;
        effort?: string;
        launch_args?: readonly string[];
      } = {},
    ) {
      await writeFile(
        join(project.root, ".fenrir/config.yaml"),
        stringify({
          roles: {
            worker: {
              kind: "codex",
              instructions: "worker.md",
              launch_args: project.launchArgs,
              ...(project.roleHome === undefined
                ? {}
                : { codex_home: project.roleHome }),
            },
            builder: {
              kind: "codex",
              instructions: "worker.md",
              launch_args: project.launchArgs,
            },
          },
          plan_partner: "worker",
          review: { role: "worker", max_cycles: 1 },
          host: {
            kind: "claude",
            launch_args: ["--permission-mode", "default"],
            ...settings,
            ...(project.maxOpen === undefined
              ? {}
              : { max_open: project.maxOpen }),
          },
          agents: {
            codex: { command: join(project.root, "agent.cjs") },
            claude: { command: join(project.root, "host.cjs") },
          },
        }),
      );
    },
    git(...args: string[]) {
      return exec("git", args, { cwd: project.root, windowsHide: true });
    },
    start(script: string, level?: RunLevel) {
      vi.stubEnv("FENRIR_FAKE_HOST", script);
      return hostStart(
        {
          run: "garden",
          branch: "feat/task",
          promptFile: "requirement.txt",
          ...(level === undefined ? {} : { level }),
        },
        project.root,
      );
    },
    async wait(): Promise<HostEvent> {
      const result = await hostWait(
        { run: "garden", timeout: withinSeconds(0.8, budget) },
        project.root,
      );
      if (result.code === 3)
        throw new Error(
          `${result.message} ${JSON.stringify(await readHost(project.root, "garden"))}`,
        );
      return JSON.parse(result.message);
    },
    answer(task = "merge") {
      return hostAnswer(
        { run: "garden", task, file: "answer.txt" },
        project.root,
      );
    },
    startOther(run: string, branch = `feat/${run}`) {
      return hostStart(
        { run, branch, promptFile: "requirement.txt" },
        project.root,
      );
    },
    async waitOther(run: string): Promise<HostEvent> {
      const result = await hostWait(
        { run, timeout: withinSeconds(0.8, budget) },
        project.root,
      );
      if (result.code === 3) throw new Error(result.message);
      return JSON.parse(result.message);
    },
    async signOff() {
      const event = await project.wait();
      expect(event).toMatchObject({
        state: "waiting-user",
        questions: [{ task: "signoff", text: "Plan?" }],
      });
      await project.answer("signoff");
    },
    async prompts() {
      return (
        await readFile(
          join(project.root, ".fenrir/runs/garden/prompts.jsonl"),
          "utf8",
        )
      )
        .trim()
        .split("\n")
        .map(
          (line) =>
            JSON.parse(line) as {
              prompt: string;
              resumed: boolean;
              nested: string | null;
              args: string[];
            },
        );
    },
  };
  let template: RepoTemplate | undefined;
  beforeAll(async () => {
    template = await createRepoTemplate({
      files: {},
      setup: async (directory) => {
        await writeFile(join(directory, ".gitignore"), "*\n");
        await writeFile(join(directory, "worker.md"), "Work.");
        await writeFile(join(directory, "requirement.txt"), "Change one file.");
        await writeFile(join(directory, "answer.txt"), "Yes, merge it.");
        await copyFile(fakeAgent, join(directory, "agent.cjs"));
        await copyFile(fakeHost, join(directory, "host.cjs"));
        await chmod(join(directory, "agent.cjs"), 0o755);
        await chmod(join(directory, "host.cjs"), 0o755);
      },
    });
  });
  beforeEach(async () => {
    if (!template) throw new Error("The project template was not created.");
    project.root = await template.copy("fenrir-host");
    project.launchArgs = [];
    project.roleHome = undefined;
    project.maxOpen = undefined;
    await mkdir(join(project.root, ".fenrir"));
    await project.configure();
    vi.stubEnv("FENRIR_CLI", JSON.stringify(fenrirCliCommand()));
    vi.stubEnv(RUN_ENV, undefined);
    vi.stubEnv(PROJECT_ENV, undefined);
    vi.stubEnv("FENRIR_HOST_POLL_MS", "50");
    vi.stubEnv("CLAUDECODE", "1");
  });
  afterEach(async () => {
    const root = project.root;
    if (!root) return;
    const gates = project.launchArgs
      .find((arg) => arg.startsWith("--fake-card-gates="))
      ?.slice("--fake-card-gates=".length);
    if (gates)
      for (const card of [1, 2, 3]) await writeFile(`${gates}-${card}`, "");
    project.root = "";
    vi.stubEnv(RUN_ENV, undefined);
    vi.stubEnv(PROJECT_ENV, undefined);
    try {
      const runs = (
        await readdir(join(root, ".fenrir/runs"), {
          withFileTypes: true,
        }).catch((error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return [];
          throw error;
        })
      )
        .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
        .map((entry) => entry.name);
      let firstError: unknown;
      const remember = (error: unknown) => {
        if (firstError === undefined) firstError = error;
      };
      for (const run of runs) {
        try {
          const host = await readHost(root, run);
          if (host && !isFinished(host.state))
            await hostStop({ run, reason: "test over" }, root);
        } catch (error) {
          remember(error);
        }
      }
      try {
        const deadline = Date.now() + within(0.3);
        while (
          Date.now() < deadline &&
          (
            await Promise.all(runs.map((run) => readRunOrEmpty(root, run)))
          ).some((run) =>
            run.agents.some((agent) => agent.status === "running"),
          )
        )
          await setTimeout(50);
      } catch (error) {
        remember(error);
      }
      if (firstError !== undefined) throw firstError;
    } finally {
      vi.unstubAllEnvs();
      vi.restoreAllMocks();
      await rm(root, {
        recursive: true,
        force: true,
        maxRetries: 20,
        retryDelay: 100,
      });
    }
  });
  afterAll(async () => {
    await template?.dispose();
  });
  return project;
}
