import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { within } from "./helpers/timing.js";

const entrypoint = fileURLToPath(new URL("../src/cli.ts", import.meta.url));

function run(...args: string[]) {
  return spawnSync(process.execPath, ["--import", "tsx", entrypoint, ...args], {
    encoding: "utf8",
    timeout: within(0.8),
  });
}

describe("fenrir CLI", () => {
  it("lists every command and exits successfully for --help", () => {
    const result = run("--help");
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    for (const command of [
      "dispatch",
      "watch",
      "status",
      "doctor",
      "task",
      "mark",
      "board",
    ]) {
      expect(result.stdout).toContain(command);
    }
    expect(result.stderr).toBe("");
  });

  it.each([
    ["unknown"],
    ["--unknown"],
    ["status", "--unknown"],
    ["status", "extra"],
    ["dispatch"],
    ["task"],
    ["task", "add"],
    ["task", "set", "only-one"],
    ["mark"],
    ["board", "extra"],
    [],
  ])("uses exit 1 for usage errors (%j)", (...args) => {
    const result = run(...args);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Usage:");
  });
});
