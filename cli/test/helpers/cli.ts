import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { within } from "./timing.js";

const entrypoint = fileURLToPath(new URL("../../src/cli.ts", import.meta.url));
const loader = import.meta.resolve("tsx");

export interface CliResult {
  stdout: string;
  stderr: string;
  code: number;
}

/** The CLI process did not end by itself, so there is no exit code to check. */
export class CliProcessError extends Error {
  constructor(
    message: string,
    readonly pid: number | undefined,
    readonly signal: NodeJS.Signals | null,
    readonly stdout: string,
    readonly stderr: string,
  ) {
    super(
      `${message}\nsignal=${signal ?? "none"}\nstdout=${stdout}\nstderr=${stderr}`,
    );
    this.name = "CliProcessError";
  }
}

/**
 * Runs the CLI as a process and resolves with its result, whatever the exit
 * code. Rejects when the process cannot start or is killed; after `timeout`
 * it is killed here, and the promise rejects once the process has closed.
 */
export function cli(
  args: string[],
  cwd: string,
  env?: NodeJS.ProcessEnv,
  input?: string | Buffer,
  timeout = within(0.8),
): Promise<CliResult> {
  const child = spawn(
    process.execPath,
    ["--import", loader, entrypoint, ...args],
    {
      cwd,
      env: env ? { ...process.env, ...env } : undefined,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    stdout += chunk;
  });
  child.stderr.on("data", (chunk: string) => {
    stderr += chunk;
  });
  return new Promise<CliResult>((resolve, reject) => {
    const command = `fenrir ${args.join(" ")}`;
    const fail = (reason: string, signal: NodeJS.Signals | null = null) =>
      reject(
        new CliProcessError(
          `${command}: ${reason}`,
          child.pid,
          signal,
          stdout,
          stderr,
        ),
      );
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeout);
    child.once("error", (error) => {
      clearTimeout(timer);
      fail(error.message);
    });
    child.once("close", (code, signal) => {
      clearTimeout(timer);
      // Checked first: on Windows a killed process can look like exit code 1.
      if (timedOut) fail(`timed out after ${timeout} ms`, signal);
      else if (code === null) fail("ended without an exit code", signal);
      else resolve({ stdout, stderr, code });
    });
    // A process that ends without reading its input closes the pipe early.
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

/** Arguments used to start the repository CLI from a child process. */
export function fenrirCliCommand(): string[] {
  return ["--import", loader, entrypoint];
}
