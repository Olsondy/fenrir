import { type ChildProcess, execFile, spawn } from "node:child_process";
import {
  lstat,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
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
  vi,
} from "vitest";
import { hookTimeoutMs, longTestTimeoutMs, within } from "./helpers/timing.js";

const exec = promisify(execFile);
const cli = fileURLToPath(new URL("../", import.meta.url));
const script = join(cli, "scripts/run-tests.mjs");
const fixtures = join(cli, "test/fixtures/run-tests");
const config = join(fixtures, "vitest.config.mjs");
const limit = within(0.4, longTestTimeoutMs);

function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw error;
  }
}

async function killTree(pid: number) {
  if (process.platform === "win32") {
    await exec("taskkill", ["/PID", String(pid), "/T", "/F"], {
      windowsHide: true,
      timeout: within(0.1),
    }).catch((error) => {
      if (alive(pid)) throw error;
    });
  } else {
    try {
      process.kill(-pid, "SIGKILL");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
    }
  }
}

describe("the test run watchdog", { timeout: longTestTimeoutMs }, () => {
  let state: string;
  let children: ChildProcess[];
  let cacheSnapshot: Awaited<ReturnType<typeof fixtureCaches>>;

  async function fixtureCaches() {
    const entries: { path: string; modified: number; size: number }[] = [];
    async function visit(path: string) {
      const info = await lstat(path).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return undefined;
        throw error;
      });
      if (!info) return;
      entries.push({ path, modified: info.mtimeMs, size: info.size });
      if (info.isDirectory()) {
        for (const name of (await readdir(path)).sort())
          await visit(join(path, name));
      }
    }
    for (const name of [".vitest", "node_modules"])
      await visit(join(fixtures, name));
    return entries;
  }

  beforeAll(async () => {
    cacheSnapshot = await fixtureCaches();
  });

  afterAll(async () => {
    expect(await fixtureCaches()).toEqual(cacheSnapshot);
  });

  beforeEach(async () => {
    state = await mkdtemp(join(tmpdir(), "fenrir-test-watchdog-"));
    children = [];
  });

  afterEach(async () => {
    const errors: unknown[] = [];
    try {
      for (const child of children) {
        if (child.pid && child.exitCode === null && child.signalCode === null) {
          await killTree(child.pid).catch((error) => errors.push(error));
        }
      }
      await writeFile(join(state, "stop-descendant"), "");
      for (const name of await readdir(state)) {
        if (!name.endsWith(".pid")) continue;
        const pid = Number(await readFile(join(state, name), "utf8"));
        if (!Number.isInteger(pid) || pid <= 0)
          throw new Error(`Bad PID in ${name}`);
        try {
          if (name === "descendant.pid") {
            await until(() => !alive(pid), hookTimeoutMs);
          } else if (alive(pid)) {
            if (name === "vitest.pid") await killTree(pid);
            if (alive(pid)) process.kill(pid, "SIGKILL");
          }
        } catch (error) {
          errors.push(error);
        }
      }
    } finally {
      vi.unstubAllEnvs();
      await rm(state, { recursive: true, force: true });
    }
    if (errors.length)
      throw new AggregateError(errors, "Fixture cleanup failed");
  });

  function start(
    mode: string,
    runLimit = String(within(0.8, longTestTimeoutMs)),
    args: string[] = [],
  ) {
    // Isolate nested runs from the outer worker, watchdog and CI job files.
    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        ([key]) =>
          !/^(VITEST|VITE_|TEST_RUN_LIMIT_MS$|FENRIR_|CI$|CI_|GITHUB_|RUNNER_)/i.test(
            key,
          ),
      ),
    );
    const child = spawn(
      process.execPath,
      [script, "--config", config, "--configLoader", "native", ...args],
      {
        cwd: cli,
        env: {
          ...env,
          TEST_RUN_LIMIT_MS: runLimit,
          FENRIR_FIXTURE_STATE: state,
          FENRIR_FIXTURE_MODE: mode,
          FENRIR_FIXTURE_BUDGET_MS: String(longTestTimeoutMs),
          FENRIR_FIXTURE_POLL_MS: String(within(0.001)),
          NO_COLOR: "1",
          FORCE_COLOR: "0",
        },
        detached: process.platform !== "win32",
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      },
    );
    children.push(child);
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      stderr += chunk;
    });
    const result = new Promise<{
      code: number | null;
      stdout: string;
      stderr: string;
    }>((resolve, reject) => {
      const timer = globalThis.setTimeout(
        () => {
          reject(
            new Error(
              `Watchdog did not close its streams.\n${stdout}\n${stderr}`,
            ),
          );
        },
        within(0.9, longTestTimeoutMs),
      );
      child.once("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
      // `exit` alone misses descendants retaining inherited output handles.
      child.once("close", (code) => {
        clearTimeout(timer);
        resolve({ code, stdout, stderr });
      });
    });
    return { child, result };
  }

  async function pid(name: string) {
    return Number(await readFile(join(state, `${name}.pid`), "utf8"));
  }

  async function until(
    predicate: () => Promise<boolean> | boolean,
    budget = longTestTimeoutMs,
  ) {
    const deadline = Date.now() + within(0.5, budget);
    while (!(await predicate())) {
      if (Date.now() >= deadline)
        throw new Error("Fixture did not reach the expected state.");
      await setTimeout(within(0.001));
    }
  }

  it("reports blocked files with -- arguments, removes completed files, and kills workers", async () => {
    const trailingArgs = ["--reporter", "json"];
    const { result } = start("hang", String(limit), ["--", ...trailingArgs]);
    const output = await result;
    expect(output.code, output.stderr).toBe(1);
    expect(output.stderr).toContain(
      `Test run reached its limit of ${limit} ms`,
    );
    expect(output.stderr).toContain("TEST_RUN_LIMIT_MS");
    expect(output.stderr).toContain(
      "test/fixtures/run-tests/blocked.fixture.mjs",
    );
    expect(output.stderr).toContain(
      "test/fixtures/run-tests/waiting.fixture.mjs",
    );
    expect(output.stderr).toContain("waiting suite > waits forever");
    expect(output.stderr).not.toContain("passed.fixture.mjs");
    expect(output.stderr).toContain("Files not started: 0");
    expect(output.stdout).toContain("RUN");
    const invocation = JSON.parse(
      await readFile(join(state, "invocation.json"), "utf8"),
    );
    expect(invocation.trailingArgs).toEqual(trailingArgs);
    expect(await readFile(join(state, "passed"), "utf8")).toBe("done");
    for (const name of ["vitest", "blocked", "waiting"]) {
      await until(async () => !alive(await pid(name)));
    }
  });

  it("isolates an intentional failure from the outer CI environment and job files", async () => {
    const files = [
      "GITHUB_STEP_SUMMARY",
      "GITHUB_OUTPUT",
      "GITHUB_ENV",
      "GITHUB_PATH",
      "GITHUB_STATE",
    ];
    for (const name of files) {
      const path = join(state, name);
      await writeFile(path, "outer job file\n");
      vi.stubEnv(name, path);
    }
    vi.stubEnv("GITHUB_ACTIONS", "true");
    vi.stubEnv("GITHUB_WORKSPACE", state);
    vi.stubEnv("RUNNER_TEMP", state);
    vi.stubEnv("CI", "true");
    vi.stubEnv("CI_JOB_ID", "outer-job");
    const output = await start("failed").result;
    expect(output.code, output.stderr).toBe(1);
    const invocation = JSON.parse(
      await readFile(join(state, "invocation.json"), "utf8"),
    );
    expect(invocation.ciEnvNames).toEqual([]);
    for (const name of files) {
      expect(await readFile(join(state, name), "utf8")).toBe(
        "outer job file\n",
      );
    }
  });

  it("closes both output streams while a detached descendant is still alive", async () => {
    const { result } = start("passed", undefined, [
      "--reporter",
      join(cli, "test/fixtures/run-tests/descendant-reporter.mjs"),
    ]);
    const output = await result;
    expect(output.code, output.stderr).toBe(0);
    expect(alive(await pid("descendant"))).toBe(true);
    expect(output.stdout).toContain("descendant stdout ready");
    expect(output.stderr).toContain("descendant stderr ready");
    expect(output.stdout).toContain(`${"x".repeat(256 * 1024)}tail\n`);
    expect(output.stderr).toContain(`${"x".repeat(256 * 1024)}tail\n`);
    expect(output.stderr).not.toContain("Test run reached its limit");
  });

  it("still reports and exits when Vitest's main thread blocks after the last file", async () => {
    const output = await start("passed", String(limit), [
      "--reporter",
      join(cli, "test/fixtures/run-tests/blocked-main-reporter.mjs"),
    ]).result;
    expect(output.code, output.stderr).toBe(1);
    expect(await readFile(join(state, "main-blocked"), "utf8")).toBe("ready");
    expect(output.stderr).toContain(
      `Test run reached its limit of ${limit} ms`,
    );
    expect(output.stderr).toContain("No test file is open");
    expect(output.stderr).toContain("Files not started: 0");
    await until(async () => !alive(await pid("vitest")));
  });

  it.each([
    ["passed", 0],
    ["failed", 1],
  ] as const)(
    "preserves %s exit code and default output",
    async (mode, code) => {
      const output = await start(mode).result;
      expect(output.code, output.stderr).toBe(code);
      expect(output.stdout).toContain("Test Files");
      expect(output.stderr).not.toContain("Test run reached its limit");
    },
  );

  it.each([["--reporter", "json"], ["--reporter=json"]])(
    "preserves caller reporters (%s)",
    async (...args) => {
      const report = join(state, "report.json");
      const output = await start("passed", undefined, [
        ...args,
        "--outputFile",
        report,
      ]).result;
      expect(output.code, output.stderr).toBe(0);
      expect(JSON.parse(await readFile(report, "utf8")).numPassedTests).toBe(1);
      expect(output.stdout).toContain("JSON report written");
      expect(output.stdout).not.toContain("Test Files");
      expect(output.stderr).not.toContain("Test run reached its limit");
    },
  );

  it("rejects invalid limits before starting Vitest", async () => {
    for (const value of [
      "",
      "0",
      "-1",
      "1.5",
      "NaN",
      "Infinity",
      "1e3",
      " 1",
      "2147483648",
    ]) {
      const output = await start("passed", value).result;
      expect(output.code).toBe(1);
      expect(output.stderr).toContain(
        "TEST_RUN_LIMIT_MS must be a whole number of milliseconds from 1 to 2147483647",
      );
      expect(await readdir(state)).toEqual([]);
    }
  });

  // Windows cannot deliver SIGINT/SIGTERM to another Node process.
  it.skipIf(process.platform === "win32").each([
    ["SIGINT", 130],
    ["SIGTERM", 143],
  ] as const)("ends the entire tree on %s", async (signal, code) => {
    const { child, result } = start("hang");
    await until(async () => {
      const files = await readdir(state);
      return (
        files.includes("blocked.pid") &&
        files.includes("waiting.pid") &&
        files.includes("passed")
      );
    });
    child.kill(signal);
    const output = await result;
    expect(output.code, output.stderr).toBe(code);
    expect(output.stderr).not.toContain("Test run reached its limit");
    for (const name of ["vitest", "blocked", "waiting"]) {
      await until(async () => !alive(await pid(name)));
    }
  });
});
