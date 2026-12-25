import { execFile, spawn } from "node:child_process";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const rawLimit = process.env.TEST_RUN_LIMIT_MS;
const limit = rawLimit === undefined ? 12 * 60 * 1000 : Number(rawLimit);
if (
  (rawLimit !== undefined && !/^\d+$/.test(rawLimit)) ||
  !Number.isInteger(limit) ||
  limit < 1 ||
  limit > 2147483647
) {
  process.stderr.write(
    "TEST_RUN_LIMIT_MS must be a whole number of milliseconds from 1 to 2147483647.\n",
  );
  process.exitCode = 1;
} else {
  await run(limit);
}

async function run(limit) {
  const { configDefaults } = await import("vitest/config");
  const args = process.argv.slice(2);
  const separator = args.indexOf("--");
  const options = separator === -1 ? args : args.slice(0, separator);
  const hasReporter = options.some(
    (arg) => arg === "--reporter" || arg.startsWith("--reporter="),
  );
  const reporters = hasReporter
    ? []
    : configDefaults.reporters.flatMap((name) => ["--reporter", name]);
  const reporter = fileURLToPath(
    new URL("./open-tests-reporter.mjs", import.meta.url),
  );
  const vitest = join(
    dirname(fileURLToPath(import.meta.resolve("vitest/package.json"))),
    "vitest.mjs",
  );
  const terminals = Boolean(process.stdout.isTTY && process.stderr.isTTY);
  const child = spawn(
    process.execPath,
    [vitest, "run", ...reporters, "--reporter", reporter, ...args],
    {
      shell: false,
      detached: process.platform !== "win32",
      windowsHide: true,
      stdio: [
        "inherit",
        terminals ? "inherit" : "pipe",
        terminals ? "inherit" : "pipe",
        "ipc",
      ],
    },
  );
  child.stdout?.pipe(process.stdout, { end: false });
  child.stderr?.pipe(process.stderr, { end: false });

  const open = new Map();
  const started = new Set();
  let total;
  let stopping = false;
  let finished = false;
  let closed = false;
  let drainTimer;
  let drainDone;
  const drained = new Promise((resolve) => {
    drainDone = resolve;
  });
  child.on("message", (event) => {
    if (event?.channel !== "fenrir:open-tests") return;
    if (
      event.type === "start" &&
      Number.isInteger(event.total) &&
      event.total >= 0
    ) {
      total = event.total;
    } else if (typeof event.id === "string") {
      if (event.type === "queued" && typeof event.path === "string") {
        started.add(event.id);
        open.set(event.id, { path: event.path, tests: new Map() });
      } else if (event.type === "finished") {
        open.delete(event.id);
      } else if (typeof event.file === "string") {
        const file = open.get(event.file);
        if (event.type === "test-start" && typeof event.name === "string") {
          file?.tests.set(event.id, event.name);
        } else if (event.type === "test-end") {
          file?.tests.delete(event.id);
        }
      }
    }
  });

  function report() {
    const lines = [
      `Test run reached its limit of ${limit} ms. Set TEST_RUN_LIMIT_MS to change it.`,
    ];
    if (open.size === 0) {
      lines.push(
        "No test file is open (Vitest did not start, or did not exit after the last file).",
      );
    } else {
      lines.push("Open test files:");
      for (const file of open.values()) {
        lines.push(
          `  ${relative(process.cwd(), file.path).replaceAll("\\", "/")}`,
        );
        for (const name of file.tests.values()) lines.push(`    ${name}`);
      }
    }
    if (total !== undefined)
      lines.push(`Files not started: ${Math.max(0, total - started.size)}`);
    return `\n${lines.join("\n")}\n`;
  }

  function drain() {
    // A detached descendant can retain Vitest's pipes after Vitest has exited.
    if (closed) drainDone();
    else drainTimer ??= setTimeout(drainDone, 1000);
    return drained;
  }

  function finish(code) {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    clearTimeout(drainTimer);
    child.stdout?.destroy();
    child.stderr?.destroy();
    if (child.connected) child.disconnect();
    child.unref();
    // Flush queued writes (including the report) before explicitly exiting.
    // Bound even this wait in case the output consumer has stopped reading.
    const flushLimit = setTimeout(() => process.exit(code), 1000);
    let pending = 2;
    const flushed = () => {
      if (--pending === 0) {
        clearTimeout(flushLimit);
        process.exit(code);
      }
    };
    process.stdout.write("", flushed);
    process.stderr.write("", flushed);
  }

  function killTree() {
    if (!child.pid) return Promise.resolve();
    if (process.platform === "win32") {
      if (child.exitCode !== null || child.signalCode !== null)
        return Promise.resolve();
      return new Promise((resolve) => {
        // Bound our wait independently of taskkill's own exit and output handles.
        const deadline = setTimeout(resolve, 5000);
        execFile(
          "taskkill",
          ["/PID", String(child.pid), "/T", "/F"],
          { windowsHide: true, timeout: 5000 },
          (error) => {
            clearTimeout(deadline);
            if (error && child.exitCode === null && child.signalCode === null)
              process.stderr.write(
                `Unable to kill test tree: ${error.message}\n`,
              );
            resolve();
          },
        );
      });
    }
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch (error) {
      if (error.code !== "ESRCH")
        process.stderr.write(`Unable to kill test tree: ${error.message}\n`);
    }
    return Promise.resolve();
  }

  async function stop(code, message = "") {
    if (stopping || finished) return;
    stopping = true;
    clearTimeout(timer);
    if (message) process.stderr.write(message);
    await Promise.all([killTree(), drain()]);
    finish(code);
  }

  const timer = setTimeout(() => {
    void stop(1, report());
  }, limit);
  process.on("SIGINT", () => {
    void stop(130);
  });
  process.on("SIGTERM", () => {
    void stop(143);
  });
  child.once("error", (error) => {
    void stop(1, `Unable to start Vitest: ${error.message}\n`);
  });
  child.once("exit", (code) => {
    clearTimeout(timer);
    if (!stopping) {
      void drain().then(() => {
        if (!stopping) finish(code ?? 1);
      });
    }
  });
  child.once("close", () => {
    closed = true;
    drainDone();
  });
}
