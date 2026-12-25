import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

writeFileSync(
  join(process.env.FENRIR_FIXTURE_STATE, "vitest.pid"),
  String(process.pid),
);
const separator = process.argv.indexOf("--");
writeFileSync(
  join(process.env.FENRIR_FIXTURE_STATE, "invocation.json"),
  JSON.stringify({
    trailingArgs: separator === -1 ? [] : process.argv.slice(separator + 1),
    ciEnvNames: Object.keys(process.env).filter((key) =>
      /^(CI$|CI_|GITHUB_|RUNNER_)/i.test(key),
    ),
  }),
);

export default defineConfig({
  root: fileURLToPath(new URL("./", import.meta.url)),
  cacheDir: join(process.env.FENRIR_FIXTURE_STATE, "vite-cache"),
  test: {
    include:
      process.env.FENRIR_FIXTURE_MODE === "hang"
        ? ["blocked.fixture.mjs", "waiting.fixture.mjs", "passed.fixture.mjs"]
        : [`${process.env.FENRIR_FIXTURE_MODE}.fixture.mjs`],
    maxWorkers: 3,
    pool: "forks",
    testTimeout: Number(process.env.FENRIR_FIXTURE_BUDGET_MS),
  },
});
