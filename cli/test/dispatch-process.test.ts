import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { parse, stringify } from "yaml";
import { readRun, readRunOrEmpty } from "../src/run/store.js";
import type { CliResult } from "./helpers/cli.js";
import {
  expectLifecycle,
  setupDispatchProject,
} from "./helpers/dispatch-project.js";
import { holdWorktrees } from "./helpers/slow-worktree.js";

// What only a real process shows: exit codes, stdout and stderr, argument
// parsing, and several processes at work at once.
describe("dispatch, status and watch with a fake adapter", () => {
  const project = setupDispatchProject();
  let root: string;
  beforeEach(() => {
    root = project.root;
  });

  /** Checks what the dispatch process printed, then waits for its agent. */
  function completed(id: string, result: CliResult) {
    expect(result.stderr).toBe("");
    expect(result.code).toBe(0);
    return project.completed(id, result.stdout.trim());
  }

  it.each(["requested", "home", "provider"] as const)(
    "prints only the agent name to stdout and one explanation to stderr (%s)",
    async (reason) => {
      const homes = join(root, "homes.yaml");
      const oldHome = join(root, "old-home");
      await mkdir(oldHome);
      await writeFile(homes, stringify({ codex: { account: oldHome } }));
      vi.stubEnv("FENRIR_HOMES_FILE", homes);
      const configFile = join(root, ".fenrir/config.yaml");
      const config = parse(await readFile(configFile, "utf8"));
      config.roles.worker.home = "account";
      await writeFile(configFile, stringify(config));
      const first = await completed(
        "test",
        await project.cli(project.dispatchArgs()),
      );
      if (reason === "home") await rm(oldHome, { recursive: true });
      delete config.roles.worker.home;
      if (reason === "provider")
        config.roles.worker.launch_args = ["-cmodel_provider=present"];
      await writeFile(configFile, stringify(config));
      const result = await project.cli(
        project.dispatchArgs("feat/task", [
          "--resume",
          first.name,
          ...(reason === "requested" ? ["--new-session"] : []),
        ]),
      );
      expect(result.code).toBe(0);
      expect(result.stdout).toBe(`${first.name}\n`);
      expect(result.stderr.trim().split("\n")).toHaveLength(1);
      expect(result.stderr).toContain("Started a new session");
      expect(result.stderr).toContain(
        reason === "requested" ? "--new-session" : reason,
      );
      if (reason === "home") expect(result.stderr).toContain('home "account"');
      expect(result.stdout + result.stderr).not.toContain(oldHome);
      expect((await project.completed("test", first.name)).attempt).toBe(2);
    },
  );

  it("sets a home only in the launched agent and keeps its path out of CLI output", async () => {
    const homes = join(root, "homes.yaml");
    const home = join(root, "account");
    await mkdir(home);
    await writeFile(homes, stringify({ codex: { account: home } }));
    vi.stubEnv("FENRIR_HOMES_FILE", homes);
    vi.stubEnv("CODEX_HOME", "caller-home");
    const configFile = join(root, ".fenrir/config.yaml");
    const config = parse(await readFile(configFile, "utf8"));
    config.roles.worker.home = "account";
    await writeFile(configFile, stringify(config));
    const result = await project.cli(project.dispatchArgs());
    expect(result.stdout + result.stderr).not.toContain(home);
    const agent = await completed("test", result);
    expect(agent).toMatchObject({ home: "account", home_path: home });
    const receipt = JSON.parse(
      await readFile(join(agent.worktree, "receipt.json"), "utf8"),
    );
    expect(receipt.home).toBe(home);
    expect(process.env.CODEX_HOME).toBe("caller-home");
    const snapshot = await project.cli(["status", "--run", "test", "--json"]);
    expect(snapshot.code).toBe(0);
    expect(snapshot.stdout + snapshot.stderr).not.toContain(home);
    expect(snapshot.stdout).not.toContain("home_path");
    expect(snapshot.stdout).not.toContain('"provider"');
    expect(JSON.parse(snapshot.stdout).agents[0].home).toBe("account");
  });

  it("detaches, streams logs and session ids, persists completion after the caller exits", async () => {
    const gate = join(root, "release");
    project.launchArgs = [
      `--fake-gate=${gate}`,
      "--sandbox",
      "workspace-write",
    ];
    await project.configure("codex", "claude", "model-one", "low");
    const result = await project.cli(project.dispatchArgs("feat/task"));
    expect(result.code).toBe(0);
    expect(result.stdout).toMatch(/^agent-[a-f0-9-]+\n$/);
    const running = await project.waitFor(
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
    const snapshot = await project.cli(["status", "--json"]);
    const state = JSON.parse(snapshot.stdout);
    expect(state.run).toBe("test");
    expect(state.agents[0]).toMatchObject({
      role: "worker",
      kind: "codex",
      status: "running",
      exit_code: null,
      log: running.log,
      model: "model-one",
      effort: "low",
    });
    expect(state.agents[0].elapsed).toBeGreaterThanOrEqual(0);
    await project.configure("codex", "claude", "model-two", "high");
    expect((await readRun(root, "test")).agents[0]).toMatchObject({
      status: "running",
      model: "model-one",
      effort: "low",
    });
    await writeFile(gate, "");
    const agent = await completed("test", result);
    expect(agent).toMatchObject({
      status: "succeeded",
      exit_code: 0,
      session_id: "fake-session",
    });
    expect(agent.ended_at).not.toBeNull();
    expect(await readFile(agent.final_message_file, "utf8")).toBe("completed");
    expect((await project.git("branch", "--show-current")).stdout.trim()).toBe(
      "main",
    );
    const receipt = JSON.parse(
      await readFile(join(agent.worktree, "receipt.json"), "utf8"),
    );
    expect(receipt.cwd).toBe(join(root, ".worktree/feat/task"));
    expect(receipt.args).toContain("--sandbox");
    expect(receipt.args).toContain("model-one");
    expect(receipt.args).not.toContain("model-two");
    expect(
      receipt.args.slice(
        receipt.args.indexOf("--effort"),
        receipt.args.indexOf("--effort") + 2,
      ),
    ).toEqual(["--effort", "low"]);
    expect(receipt.args).not.toContain("--yolo");
    // The prompt arrives on stdin; argv ends with codex's stdin marker.
    expect(receipt.args.at(-1)).toBe("-");
    expect(receipt.stdin).toBe(
      `Follow the worker instructions.\n\n${await readFile(join(root, "task.txt"), "utf8")}`,
    );
    expect((await project.cli(["status", "--run", "test"])).stdout).toContain(
      "succeeded",
    );
  });

  it("serializes concurrent dispatches and completions without losing agents", async () => {
    const results = await Promise.all([
      project.cli(project.dispatchArgs("feat/one")),
      project.cli(project.dispatchArgs("feat/two")),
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
    project.launchArgs = [`--fake-gate=${gate}`];
    await project.configure();
    const held = await holdWorktrees(root, "one", "two");
    try {
      const first = project.cli(project.dispatchArgs("feat/one"));
      await held.one.started();
      const second = project.cli(project.dispatchArgs("feat/two"));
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
      const added = await project.cli([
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
    project.launchArgs = [`--fake-gate=${join(root, "release")}`];
    await project.configure();
    const results = await Promise.all([
      project.cli(project.dispatchArgs("feat/task", ["--run", "test"])),
      project.cli(project.dispatchArgs("feat/task", ["--run", "other"])),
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

  it("requires a named run and records it as the current one", async () => {
    const unnamed = await project.cli([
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
    await project.completed("test", await project.dispatch());
    expect(
      (await readFile(join(root, ".fenrir/runs/.current-run"), "utf8")).trim(),
    ).toBe("test");
  });

  it("records startup failure and reports a missing binary without hanging", async () => {
    project.command = join(root, "missing");
    await project.configure();
    const result = await project.cli(project.dispatchArgs("feat/task"));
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

  it.each([
    [["--new-session"], "--new-session requires --resume"],
    [["--run", "../escape"], "Invalid run or agent id"],
    [["--resume", "unknown"], "Unknown agent"],
    [["--role", "missing"], "Unknown role"],
    [["--branch", "../escape"], "project-relative path"],
    [["--prompt-file", "missing.txt"], "ENOENT"],
  ])(
    "returns exit 1 for invalid dispatch input (%j)",
    async (extra, message) => {
      const result = await project.cli(
        project.dispatchArgs("feat/task", extra),
      );
      expect(result.code).toBe(1);
      expect(result.stderr).toContain(message);
      expect(result.stdout).toBe("");
    },
  );

  it("reports absent runs and refuses corrupt state", async () => {
    expect((await project.cli(["status"])).stdout).toContain("No runs yet");
    expect(
      JSON.parse((await project.cli(["status", "--json"])).stdout),
    ).toEqual({
      run: null,
      agents: [],
    });
    expect((await project.cli(["status", "--run", "missing"])).code).toBe(1);
    await project.completed("test", await project.dispatch());
    await writeFile(join(root, ".fenrir/runs/test/run.json"), "{broken");
    expect((await project.cli(["status"])).stderr).toContain("Cannot read run");
    expect((await project.cli(project.dispatchArgs())).stderr).toContain(
      "Cannot read run",
    );
  });
});
