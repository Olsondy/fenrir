import { type ChildProcess, fork } from "node:child_process";
import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  recoverSupervisorLocks,
  withDispatchLock,
  withRunLock,
} from "../src/run/store.js";
import { within } from "./helpers/timing.js";

describe("atomic run locks across process death", () => {
  let root: string;
  const children: { child: ChildProcess; exit: Promise<void> }[] = [];
  const lockPath = (kind: string) =>
    join(root, ".fenrir", "runs", `.${kind}.lock`);
  const take = (kind: string, operation: () => Promise<void>) =>
    kind === "state"
      ? withRunLock(root, operation, {
          deadline: performance.now() + within(0.05),
        })
      : withDispatchLock(root, operation, { waitMs: within(0.05) });
  const paused = async (
    kind: string,
    phase: string,
    mode = "holder",
    deadPid?: number,
  ) => {
    const child = fork(
      new URL("./fixtures/lock-holder.cjs", import.meta.url),
      [root, kind, phase, mode, String(deadPid ?? "")],
      {
        execArgv: ["--import", import.meta.resolve("tsx")],
        stdio: ["ignore", "ignore", "pipe", "ipc"],
        windowsHide: true,
      },
    );
    const exit = new Promise<void>((resolve) =>
      child.once("exit", () => resolve()),
    );
    children.push({ child, exit });
    let stderr = "";
    child.stderr?.on("data", (chunk) => {
      stderr += chunk;
    });
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`Lock holder did not pause: ${stderr}`)),
        within(0.4),
      );
      const fail = (error: Error) => {
        clearTimeout(timer);
        reject(error);
      };
      child.once("error", fail);
      child.once("exit", () =>
        fail(new Error(`Lock holder exited: ${stderr}`)),
      );
      child.once("message", (message: { ready?: boolean; error?: string }) => {
        clearTimeout(timer);
        if (message.ready) resolve();
        else reject(new Error(message.error));
      });
    });
    return {
      pid: child.pid as number,
      async kill() {
        child.kill("SIGKILL");
        await exit;
      },
    };
  };

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "fenrir-lock-crash-"));
  });
  afterEach(async () => {
    for (const { child, exit } of children.splice(0)) {
      if (child.exitCode === null && child.signalCode === null)
        child.kill("SIGKILL");
      await exit;
    }
    await rm(root, { recursive: true, force: true });
  });

  for (const kind of ["state", "dispatch"]) {
    it.each([
      "before-write",
      "before-link",
      "after-link",
      "before-unlink",
      "after-unlink",
    ])(`recovers the ${kind} lock after SIGKILL at %s`, async (phase) => {
      const holder = await paused(kind, phase);
      const held = phase === "after-link" || phase === "before-unlink";
      if (held) {
        expect((await readFile(lockPath(kind), "utf8")).split("\n")[0]).toBe(
          String(holder.pid),
        );
        await recoverSupervisorLocks(root, holder.pid);
        const operation = async () => {
          throw new Error("Two live processes acquired the lock");
        };
        const contender =
          kind === "state"
            ? withRunLock(root, operation, {
                deadline: performance.now() + within(0.005),
              })
            : withDispatchLock(root, operation, { waitMs: within(0.005) });
        await expect(contender).rejects.toThrow(/locked|deadline/);
      } else {
        await expect(access(lockPath(kind))).rejects.toThrow("ENOENT");
        await take(kind, async () => {});
      }
      await holder.kill();
      await recoverSupervisorLocks(root, holder.pid);
      await take(kind, async () => {});
      await expect(access(lockPath(kind))).rejects.toThrow("ENOENT");
    });

    it.each(["recovery-claim", "before-unlink", "recovery-cleanup-failure"])(
      `recovers a killed reclaimer of the ${kind} lock at %s`,
      async (phase) => {
        const holder = await paused(kind, "after-link");
        await holder.kill();
        const reclaimer = await paused(kind, phase, "recover", holder.pid);
        // A second recovery must not compete with the elected live reclaimer.
        await recoverSupervisorLocks(root, holder.pid);
        await access(lockPath(kind));
        await reclaimer.kill();
        await recoverSupervisorLocks(root, holder.pid);
        await take(kind, async () => {
          // Delayed recoveries of the old owner cannot remove its successor.
          await Promise.all(
            Array.from({ length: 5 }, () =>
              recoverSupervisorLocks(root, holder.pid),
            ),
          );
          await access(lockPath(kind));
        });
      },
    );

    it(`automatically recovers the ${kind} lock of a killed monitor`, async () => {
      const monitor = await paused(kind, "after-link");
      await monitor.kill();
      // No supervisor PID or explicit recovery is needed by the next writer.
      await take(kind, async () => {});
      await expect(access(lockPath(kind))).rejects.toThrow("ENOENT");
    });
  }
});
