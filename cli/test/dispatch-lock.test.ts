import { spawnSync } from "node:child_process";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  recoverSupervisorLocks,
  withDispatchLock,
  withRunLock,
} from "../src/run/store.js";
import { within } from "./helpers/timing.js";

describe("the dispatch lock", () => {
  let root: string;
  let lock: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "fenrir-lock-"));
    lock = join(root, ".fenrir", "runs", ".dispatch.lock");
    await mkdir(join(root, ".fenrir", "runs"), { recursive: true });
  });

  afterEach(() => rm(root, { recursive: true, force: true }));

  it("names its owner, leaves the state lock free and is released after a failure", async () => {
    await expect(
      withDispatchLock(root, async () => {
        expect(await readFile(lock, "utf8")).toBe(`${process.pid}\n`);
        await withRunLock(root, async () => {});
        throw new Error("preparation failed");
      }),
    ).rejects.toThrow("preparation failed");
    await expect(access(lock)).rejects.toThrow("ENOENT");
  });

  it("admits one holder at a time", async () => {
    let holders = 0;
    let most = 0;
    await Promise.all(
      Array.from({ length: 5 }, () =>
        withDispatchLock(root, async () => {
          holders += 1;
          most = Math.max(most, holders);
          await readFile(lock, "utf8");
          holders -= 1;
        }),
      ),
    );
    expect(most).toBe(1);
  });

  it("fails at once when the owner has stopped, and keeps the lock", async () => {
    const { pid } = spawnSync(process.execPath, ["-e", ""], {
      windowsHide: true,
    });
    await writeFile(lock, `${pid}\n`);
    // The default limit is minutes: only the check of the owner ends this in time.
    const attempt = withDispatchLock(root, async () => {});
    await expect(attempt).rejects.toThrow(
      `locked at ${lock}, but its owner (process ${pid}) has stopped. Remove that file, then retry.`,
    );
    await access(lock);
  });

  it("reclaims a dead supervisor's dispatch and state locks, while preserving live locks", async () => {
    const { pid } = spawnSync(process.execPath, ["-e", ""], {
      windowsHide: true,
    });
    const state = join(root, ".fenrir/runs/.state.lock");
    await mkdir(state);
    await writeFile(join(state, "owner"), `${pid}\n`);
    await writeFile(lock, `${pid}\n`);
    await recoverSupervisorLocks(root, process.pid);
    await access(state);
    await access(lock);
    await recoverSupervisorLocks(root, pid);
    await expect(access(state)).rejects.toThrow("ENOENT");
    await expect(access(lock)).rejects.toThrow("ENOENT");
    await withDispatchLock(root, () => withRunLock(root, async () => {}));
  });

  it.each([
    ["a running owner", `${process.pid}\n`],
    ["an owner that has not written its id", ""],
  ])("waits for %s up to the limit", async (_, content) => {
    await writeFile(lock, content);
    await expect(
      withDispatchLock(root, async () => {}, { waitMs: within(0.005) }),
    ).rejects.toThrow(
      `locked at ${lock} by another dispatch or host start. Retry, or remove that file if its owner has stopped.`,
    );
    await access(lock);
  });
});
