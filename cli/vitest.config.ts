import { defineConfig } from "vitest/config";
import { hookTimeoutMs, testTimeoutMs } from "./test/helpers/timing.js";

export default defineConfig({
  test: {
    // Node, tsx, a detached monitor and a fake agent exceed the default 5 s budget.
    testTimeout: testTimeoutMs,
    hookTimeout: hookTimeoutMs,
  },
});
