import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { startBusyLoops } from "./helpers/busy.js";
import { within } from "./helpers/timing.js";

const fixture = fileURLToPath(
  new URL("./fixtures/busy-loop.cjs", import.meta.url),
);

function exitCode(args: string[]): Promise<number | null> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [fixture, ...args], {
      stdio: "ignore",
      windowsHide: true,
    });
    child.once("error", () => resolve(null));
    child.once("exit", (code) => resolve(code));
  });
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe("busy loops", () => {
  it("ends by itself at its deadline", async () => {
    const started = Date.now();
    expect(await exitCode([String(within(0.02)), String(process.pid)])).toBe(0);
    expect(Date.now() - started).toBeGreaterThanOrEqual(within(0.015));
    expect(Date.now() - started).toBeLessThan(within(0.1));
  });

  it("stops a long loop early and can be stopped twice", async () => {
    const started = Date.now();
    const loops = startBusyLoops(1, within(0.5));
    expect(loops.pids).toHaveLength(1);
    const [pid] = loops.pids;
    await loops.stop();
    expect(Date.now() - started).toBeLessThan(within(0.1));
    expect(pid === undefined || isAlive(pid)).toBe(false);
    await loops.stop();
  });

  it("refuses an invalid duration", async () => {
    expect(await exitCode(["invalid"])).not.toBe(0);
    expect(await exitCode([])).not.toBe(0);
  });

  it("throws when a busy loop cannot start without crashing", async () => {
    expect(() =>
      startBusyLoops(1, within(0.1), "definitely-not-a-real-executable"),
    ).toThrow(/Unable to start busy loop 1: no process id/);
    await new Promise<void>((resolve) => setImmediate(resolve));
  });
});
