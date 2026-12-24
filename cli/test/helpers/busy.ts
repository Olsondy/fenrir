import { type ChildProcess, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const fixture = fileURLToPath(
  new URL("../fixtures/busy-loop.cjs", import.meta.url),
);

export function startBusyLoops(
  count: number,
  durationMs: number,
  executable = process.execPath,
): { pids: number[]; stop(): Promise<void> } {
  if (!Number.isInteger(count) || count < 0) {
    throw new RangeError("Busy loop count must be a non-negative integer.");
  }
  if (!Number.isInteger(durationMs) || durationMs <= 0) {
    throw new RangeError("Busy loop duration must be a positive integer.");
  }

  const children: ChildProcess[] = [];
  const pids: number[] = [];
  let stopping: Promise<void> | undefined;
  const stop = async (): Promise<void> => {
    if (stopping) return stopping;
    stopping = (async () => {
      for (const child of children) {
        if (child.exitCode === null && child.signalCode === null) {
          child.kill();
        }
      }
      await Promise.all(
        children.map(
          (child) =>
            new Promise<void>((resolve) => {
              if (child.exitCode !== null || child.signalCode !== null) {
                resolve();
                return;
              }
              child.once("exit", () => resolve());
              child.once("error", () => resolve());
            }),
        ),
      );
    })();
    return stopping;
  };

  for (let index = 0; index < count; index += 1) {
    let child: ChildProcess;
    try {
      child = spawn(
        executable,
        [fixture, String(durationMs), String(process.pid)],
        {
          detached: false,
          stdio: "ignore",
          windowsHide: true,
        },
      );
    } catch (error) {
      void stop();
      throw new Error(
        `Unable to start busy loop ${index + 1}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    child.on("error", () => undefined);
    if (child.pid === undefined) {
      void stop();
      throw new Error(`Unable to start busy loop ${index + 1}: no process id`);
    }
    children.push(child);
    pids.push(child.pid);
  }

  return { pids, stop };
}
