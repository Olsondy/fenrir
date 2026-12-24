import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CliProcessError, cli } from "./helpers/cli.js";
import { createRepoTemplate } from "./helpers/git-repo.js";
import { within } from "./helpers/timing.js";

describe("CLI process helper", () => {
  it("passes stdin to task batch and closes it", async () => {
    const template = await createRepoTemplate({
      commit: true,
      setup: async (root) => {
        await mkdir(join(root, ".fenrir"));
      },
    });
    let root: string | undefined;
    try {
      root = await template.copy("fenrir-cli-helper");
      const result = await cli(
        ["task", "batch", "--run", "missing"],
        root,
        undefined,
        "mark plan\n",
      );
      expect(result.stderr).toBe("");
      expect(result.code).toBe(0);
      expect(result.stdout).toContain("phase plan");
    } finally {
      await template.dispose();
      if (root)
        await rm(root, {
          recursive: true,
          force: true,
          maxRetries: 20,
          retryDelay: 100,
        });
    }
  });

  it("returns a structured result for a CLI failure", async () => {
    const result = await cli(["dispatch"], process.cwd());
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("--role");
  });

  it("a process that is killed makes the helper throw instead of returning exit code 1", async () => {
    // Far shorter than Node needs to start, so the CLI cannot end by itself.
    const error = await cli(
      ["--help"],
      process.cwd(),
      undefined,
      undefined,
      within(0.001),
    ).then(
      (result) => result,
      (reason: unknown) => reason,
    );
    expect(error).toBeInstanceOf(CliProcessError);
    const { message, pid } = error as CliProcessError;
    expect(message).toContain("timed out");
    // The helper waited for the end: no process is left behind.
    expect(pid).toBeGreaterThan(0);
    expect(() => process.kill(pid as number, 0)).toThrow("ESRCH");
  });
});
