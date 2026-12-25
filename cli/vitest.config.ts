import { availableParallelism } from "node:os";
import { defineConfig } from "vitest/config";
import { hookTimeoutMs, testTimeoutMs } from "./test/helpers/timing.js";

export default defineConfig({
  test: {
    env: { FENRIR_BOARD_AUTO_START: "0" },
    // Node, tsx, a detached monitor and a fake agent exceed the default 5 s budget.
    testTimeout: testTimeoutMs,
    hookTimeout: hookTimeoutMs,
    // Vitest's default, but at most 8: the slowest files start many processes
    // each, and with more files side by side every one of their tests gets
    // slower while the suite does not finish sooner.
    maxWorkers: Math.min(8, Math.max(1, availableParallelism() - 1)),
  },
});
