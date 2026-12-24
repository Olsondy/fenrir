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
import { performance } from "node:perf_hooks";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  recoverSupervisorLocks,
  withDispatchLock,
  withRunLock,
} from "../src/run/store.js";
import { within } from "./helpers/timing.js";

vi.mock("node:fs/promises", { spy: true });
const realFs =
  await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");

describe("the dispatch lock", () => {
  let root: string;
  let lock: string;

  beforeEach(async () => {
    vi.clearAllMocks();
    root = await mkdtemp(join(tmpdir(), "fenrir-lock-"));
    lock = join(root, ".fenrir", "runs", ".dispatch.lock");
    await mkdir(join(root, ".fenrir", "runs"), { recursive: true });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(root, { recursive: true, force: true });
  });

  it.each(["EBUSY", "EPERM", "EACCES"])(
    "retries %s when releasing the state lock on Windows",
    async (code) => {
      const platform = Object.getOwnPropertyDescriptor(process, "platform");
      Object.defineProperty(process, "platform", { value: "win32" });
      try {
        const state = join(root, ".fenrir", "runs", ".state.lock");
        let failed = false;
        vi.mocked(rm).mockImplementation(async (file, options) => {
          if (file === state && !failed) {
            failed = true;
            throw Object.assign(new Error("file held"), { code });
          }
          return realFs.rm(file, options);
        });
        await withRunLock(root, async () => {});
        expect(
          vi.mocked(rm).mock.calls.filter(([file]) => file === state),
        ).toHaveLength(2);
        await expect(
          access(join(root, ".fenrir/runs/.state.lock")),
        ).rejects.toThrow("ENOENT");
        await withRunLock(root, async () => {});
      } finally {
        if (platform) Object.defineProperty(process, "platform", platform);
      }
    },
  );

  it("releases the state lock when writing its owner fails", async () => {
    const operation = vi.fn(async () => {});
    vi.mocked(writeFile).mockRejectedValueOnce(new Error("owner write failed"));
    await expect(withRunLock(root, operation)).rejects.toThrow(
      "owner write failed",
    );
    expect(operation).not.toHaveBeenCalled();
    await expect(
      access(join(root, ".fenrir/runs/.state.lock")),
    ).rejects.toThrow("ENOENT");
    await withRunLock(root, async () => {});
  });

  it("names its owner, leaves the state lock free and is released after a failure", async () => {
    await expect(
      withDispatchLock(root, async () => {
        expect((await readFile(lock, "utf8")).split("\n")[0]).toBe(
          String(process.pid),
        );
        await withRunLock(root, async () => {});
        throw new Error("preparation failed");
      }),
    ).rejects.toThrow("preparation failed");
    await expect(access(lock)).rejects.toThrow("ENOENT");
  });

  it("releases an acquired lock if its candidate cleanup fails", async () => {
    let failed = false;
    vi.mocked(rm).mockImplementation(async (file, options) => {
      if (String(file).endsWith(".tmp") && !failed) {
        failed = true;
        throw new Error("candidate cleanup failed");
      }
      return realFs.rm(file, options);
    });
    const operation = vi.fn(async () => {});
    await expect(withDispatchLock(root, operation)).rejects.toThrow(
      "candidate cleanup failed",
    );
    expect(operation).not.toHaveBeenCalled();
    await expect(access(lock)).rejects.toThrow("ENOENT");
    await withDispatchLock(root, async () => {});
  });

  it.each([withRunLock, withDispatchLock])(
    "admits one holder at a time: %s",
    async (take) => {
      let holders = 0;
      let most = 0;
      const name = take === withRunLock ? ".state.lock" : ".dispatch.lock";
      await Promise.all(
        Array.from({ length: 5 }, () =>
          take(root, async () => {
            holders += 1;
            most = Math.max(most, holders);
            await readFile(join(root, ".fenrir", "runs", name), "utf8");
            holders -= 1;
          }),
        ),
      );
      expect(most).toBe(1);
    },
  );

  it("excludes legacy state writers at the same path in both directions", async () => {
    const state = join(root, ".fenrir", "runs", ".state.lock");
    await withRunLock(root, async () => {
      await expect(mkdir(state)).rejects.toThrow("EEXIST");
    });
    await mkdir(state);
    await writeFile(join(state, "owner"), `${process.pid}\n`);
    await expect(
      withRunLock(root, async () => {}, {
        deadline: performance.now() + within(0.005),
      }),
    ).rejects.toThrow("deadline");
    expect(await readFile(join(state, "owner"), "utf8")).toBe(
      `${process.pid}\n`,
    );
  });

  it("recovers a dead owner even when it was not the supervisor", async () => {
    const { pid } = spawnSync(process.execPath, ["-e", ""], {
      windowsHide: true,
    });
    await writeFile(lock, `${pid}\n`);
    await withDispatchLock(root, async () => {
      expect((await readFile(lock, "utf8")).split("\n")[0]).toBe(
        String(process.pid),
      );
    });
    await expect(access(lock)).rejects.toThrow("ENOENT");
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
