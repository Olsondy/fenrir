import { execFile } from "node:child_process";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stringify } from "yaml";
import { dispatch } from "../src/commands/dispatch.js";
import {
  type HostEvent,
  hostAnswer,
  hostResume,
  hostStart,
  hostStop,
  hostWait,
} from "../src/commands/host.js";
import { watch } from "../src/commands/watch.js";
import { readEvents } from "../src/events/log.js";
import { readHost, supervisorAlive, writeHost } from "../src/host/state.js";
import { PROJECT_ENV, RUN_ENV } from "../src/run/select.js";
import { readRunOrEmpty, withRunLock, writeRun } from "../src/run/store.js";
import { holdWorktrees } from "./helpers/slow-worktree.js";
import { within, withinSeconds } from "./helpers/timing.js";

const exec = promisify(execFile);
const fixture = (name: string) =>
  fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));

describe("a managed host, from start to close", () => {
  let root: string;
  let launchArgs: string[];

  beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), "fenrir-host-")));
    launchArgs = [];
    await copyFile(fixture("fake-agent.cjs"), join(root, "agent.cjs"));
    await copyFile(fixture("fake-host.cjs"), join(root, "host.cjs"));
    await writeFile(join(root, "worker.md"), "Work.");
    await writeFile(join(root, "requirement.txt"), "Change one file.");
    await writeFile(join(root, "answer.txt"), "Yes, merge it.");
    await writeFile(join(root, ".gitignore"), "*\n");
    await mkdir(join(root, ".fenrir"));
    await git("init", "-b", "main");
    await git("config", "user.name", "Test User");
    await git("config", "user.email", "test@example.com");
    await git("commit", "--allow-empty", "-m", "test: initialize fixture");
    await configure();
    vi.stubEnv(
      "FENRIR_CLI",
      JSON.stringify([
        "--import",
        import.meta.resolve("tsx"),
        fileURLToPath(new URL("../src/cli.ts", import.meta.url)),
      ]),
    );
    // The suite may itself run in a managed host's session, which may not start hosts.
    vi.stubEnv(RUN_ENV, undefined);
    vi.stubEnv(PROJECT_ENV, undefined);
    vi.stubEnv("FENRIR_HOST_POLL_MS", "50");
    vi.stubEnv("CLAUDECODE", "1");
  });

  afterEach(async () => {
    const host = await readHost(root, "garden").catch(() => null);
    if (host && host.state !== "closed" && host.state !== "stopped")
      await hostStop({ run: "garden", reason: "test over" }, root);
    const deadline = Date.now() + within(0.3);
    while (
      Date.now() < deadline &&
      (await readRunOrEmpty(root, "garden")).agents.some(
        (agent) => agent.status === "running",
      )
    )
      await setTimeout(50);
    vi.unstubAllEnvs();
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

  async function configure() {
    await writeFile(
      join(root, ".fenrir/config.yaml"),
      stringify({
        roles: {
          worker: {
            kind: "codex",
            instructions: "worker.md",
            launch_args: launchArgs,
          },
          builder: {
            kind: "codex",
            instructions: "worker.md",
            launch_args: launchArgs,
          },
        },
        plan_partner: "worker",
        review: { role: "worker", max_cycles: 1 },
        host: { kind: "claude", launch_args: ["--permission-mode", "default"] },
        agents: {
          codex: { command: join(root, "agent.cjs") },
          claude: { command: join(root, "host.cjs") },
        },
      }),
    );
    if (process.platform !== "win32")
      await exec("chmod", ["755", "agent.cjs", "host.cjs"], { cwd: root });
  }

  function start(script: string) {
    vi.stubEnv("FENRIR_FAKE_HOST", script);
    return hostStart(
      {
        run: "garden",
        branch: "feat/task",
        promptFile: "requirement.txt",
      },
      root,
    );
  }

  async function wait(): Promise<HostEvent> {
    const result = await hostWait(
      { run: "garden", timeout: withinSeconds(0.8) },
      root,
    );
    if (result.code === 3)
      throw new Error(
        `${result.message} ${JSON.stringify(await readHost(root, "garden"))}`,
      );
    return JSON.parse(result.message);
  }

  const answer = (task = "merge") =>
    hostAnswer({ run: "garden", task, file: "answer.txt" }, root);

  async function signOff() {
    expect(await wait()).toMatchObject({
      state: "waiting-user",
      questions: [{ task: "signoff", text: "Plan?" }],
    });
    await answer("signoff");
  }

  async function prompts() {
    return (
      await readFile(join(root, ".fenrir/runs/garden/prompts.jsonl"), "utf8")
    )
      .trim()
      .split("\n")
      .map(
        (line) =>
          JSON.parse(line) as {
            prompt: string;
            resumed: boolean;
            nested: string | null;
          },
      );
  }

  it("wakes the host for an agent and an answer, and closes it after the checks", async () => {
    await start("work");
    await expect(watch({ run: "garden" }, root)).rejects.toThrow("host wait");
    await signOff();
    const question = await wait();
    expect(question).toMatchObject({
      state: "waiting-user",
      questions: [{ task: "merge", text: "Merge feat/task?" }],
    });
    // No process waits for the user.
    expect((await readHost(root, "garden"))?.supervisor).toBeNull();
    await answer();
    expect(await wait()).toMatchObject({
      state: "closed",
      summary_file: ".fenrir/runs/garden/summary.md",
    });
    const sent = await prompts();
    expect(sent.map((entry) => entry.resumed)).toEqual([
      false,
      true,
      true,
      true,
      true,
      true,
    ]);
    expect(sent.every((entry) => entry.nested === null)).toBe(true);
    expect(sent[1]?.prompt).toContain("Change one file.");
    expect(sent[3]?.prompt).toContain('"status":"succeeded"');
    expect(sent[4]?.prompt).toContain("Yes, merge it.");
    expect(sent[5]?.prompt).toContain("summary.md is missing");
    const events = await readEvents(root, "garden");
    expect(events.at(-1)).toMatchObject({
      type: "host.closed",
      status: "done",
    });
    // The vendor reports a session total; each turn records its own share.
    expect(
      events.flatMap((event) =>
        event.type === "host.turn_ended" ? [event.usage?.cost?.amount] : [],
      ),
    ).toEqual([0.1, 0, 0, 0, 0, 0]);
    // The next run can start now, and gets the summary's path.
    await hostStart(
      {
        run: "orchard",
        branch: "feat/next",
        promptFile: "requirement.txt",
        afterRun: "garden",
      },
      root,
    );
    await hostStop({ run: "orchard", reason: "test over" }, root);
  });

  it("prepares the worktree without the state lock, and still starts one host", async () => {
    const held = await holdWorktrees(root, "task");
    try {
      const first = start("work");
      await held.task.started();
      await withRunLock(root, async () => {
        expect(await readHost(root, "garden")).toBeNull();
      });
      const second = expect(
        hostStart(
          { run: "orchard", branch: "feat/b", promptFile: "requirement.txt" },
          root,
        ),
      ).rejects.toThrow('Run "garden" still has an open host');
      await held.task.release();
      await first;
      await second;
      expect(await readHost(root, "orchard")).toBeNull();
    } finally {
      await held.task.release();
    }
  });

  it("checks the sign-off again after the preparation", async () => {
    await start("work");
    const host = await readHost(root, "garden");
    if (!host) throw new Error("The host was not recorded.");
    const held = await holdWorktrees(root, "early");
    try {
      const pending = expect(
        dispatch(
          {
            run: "orchard",
            role: "builder",
            branch: "feat/early",
            promptFile: "requirement.txt",
          },
          root,
        ),
      ).rejects.toThrow('Run "orchard" is not in the build phase');
      // The preparation has begun, so the checks before it found no host.
      await held.early.started();
      await mkdir(join(root, ".fenrir/runs/orchard"), { recursive: true });
      await withRunLock(root, () =>
        writeHost(root, { ...host, run: "orchard", state: "stopped" }),
      );
      await held.early.release();
      await pending;
      expect((await readRunOrEmpty(root, "orchard")).agents).toEqual([]);
    } finally {
      await held.early.release();
    }
  });

  it("refuses a run id that was taken during the preparation", async () => {
    const held = await holdWorktrees(root, "task");
    try {
      const pending = expect(start("work")).rejects.toThrow(
        'Run "garden" already exists',
      );
      await held.task.started();
      await withRunLock(root, () =>
        writeRun(root, { id: "garden", agents: [] }),
      );
      await held.task.release();
      await pending;
      expect(await readHost(root, "garden")).toBeNull();
    } finally {
      await held.task.release();
    }
  });

  it("blocks when the preflight fails, and checks again on resume", async () => {
    await start("no-git");
    const event = await wait();
    expect(event).toMatchObject({ state: "blocked", reason: "preflight" });
    expect(event.note).toContain("git status --short");
    vi.stubEnv("FENRIR_FAKE_HOST", "denied");
    await hostResume({ run: "garden" }, root);
    expect(await wait()).toMatchObject({
      state: "blocked",
      reason: "permission",
      denied: ["Bash: pnpm test"],
    });
    expect((await prompts()).map((entry) => entry.resumed)).toEqual([
      false,
      false,
      true,
    ]);
  });

  it("blocks on a question that an answer did not settle", async () => {
    await start("repeat");
    expect(await wait()).toMatchObject({ state: "waiting-user" });
    await expect(hostResume({ run: "garden" }, root)).rejects.toThrow(
      "waits for the user",
    );
    await answer();
    expect(await wait()).toMatchObject({
      state: "blocked",
      reason: "no-progress",
    });
  });

  it("keeps an agent's result when the supervisor dies, and one host per project", async () => {
    launchArgs = [`--fake-gate=${join(root, "release")}`];
    await configure();
    await start("lost");
    await signOff();
    const deadline = Date.now() + within(0.5);
    while ((await readHost(root, "garden"))?.state !== "waiting-agent") {
      if (Date.now() > deadline) throw new Error("The agent did not start.");
      await setTimeout(50);
    }
    await expect(
      hostStart(
        { run: "orchard", branch: "feat/b", promptFile: "requirement.txt" },
        root,
      ),
    ).rejects.toThrow('Run "garden" still has an open host');
    const beat = join(root, ".fenrir/runs/garden/host.beat");
    process.kill(Number(await readFile(beat, "utf8")), "SIGKILL");
    await writeFile(join(root, "release"), "");
    await setTimeout(200);
    await rm(join(root, ".fenrir/runs/.state.lock"), {
      recursive: true,
      force: true,
    });
    await utimes(beat, 0, 0);
    expect(await supervisorAlive(root, "garden")).toBe(false);
    expect(await wait()).toMatchObject({ state: "interrupted" });
    await hostResume({ run: "garden" }, root);
    expect(await wait()).toMatchObject({ state: "waiting-user" });
    const last = (await prompts()).at(-1)?.prompt;
    expect(last).toContain("The run was interrupted");
    expect(last).toContain('"status":"succeeded"');
  });
});
