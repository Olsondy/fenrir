import { fork } from "node:child_process";

/** What a detached process sends once it has taken over its task, or why it could not. */
export interface StartReport {
  ready?: boolean;
  error?: string;
}

/**
 * Starts `modules/<name>` as a process that outlives this one, sends it one
 * message and waits until it reports that it is ready.
 */
export async function startDetached(
  module: URL,
  message: object,
  options: { cwd: string; label: string; timeoutMs?: number },
): Promise<void> {
  const source = module.pathname.endsWith(".ts");
  const child = fork(module, [], {
    detached: true,
    windowsHide: true,
    cwd: options.cwd,
    execArgv: source ? ["--import", import.meta.resolve("tsx")] : [],
    stdio: ["ignore", "ignore", "ignore", "ipc"],
  });
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () =>
          reject(
            new Error(
              `${options.label} did not start within ${(options.timeoutMs ?? 10_000) / 1000} seconds.`,
            ),
          ),
        options.timeoutMs ?? 10_000,
      );
      const cleanup = () => clearTimeout(timer);
      child.once("error", (error) => {
        cleanup();
        reject(error);
      });
      child.once("exit", (code) => {
        cleanup();
        reject(new Error(`${options.label} exited before startup (${code}).`));
      });
      child.once("message", (report: StartReport) => {
        cleanup();
        if (report.ready) resolve();
        else
          reject(
            new Error(report.error ?? `${options.label} failed to start.`),
          );
      });
      child.send(message, (error) => {
        if (error) {
          cleanup();
          reject(error);
        }
      });
    });
  } catch (error) {
    child.kill("SIGKILL");
    throw error;
  } finally {
    if (child.connected) child.disconnect();
    child.unref();
  }
}
