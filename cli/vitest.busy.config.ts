import { constants, setPriority } from "node:os";
import { defineConfig, mergeConfig } from "vitest/config";
import baseConfig from "./vitest.config.js";

export default defineConfig(({ mode }) => {
  setPriority(process.pid, constants.priority.PRIORITY_BELOW_NORMAL);
  return mergeConfig(baseConfig, {
    test:
      mode === "idle" ? {} : { globalSetup: "./test/helpers/busy-setup.ts" },
  });
});
