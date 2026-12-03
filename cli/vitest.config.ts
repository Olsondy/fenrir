import { defineConfig } from "vitest/config";

// Every dispatch test starts Node, tsx, a detached monitor and a fake agent.
// Process creation on Windows is several times slower than on Linux, so the
// default 5 s budget measures the runner, not fenrir.
const windows = process.platform === "win32";

export default defineConfig({
  test: {
    testTimeout: windows ? 30_000 : 5_000,
    hookTimeout: windows ? 30_000 : 10_000,
  },
});
