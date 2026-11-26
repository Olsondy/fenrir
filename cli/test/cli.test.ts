import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const entrypoint = fileURLToPath(new URL("../src/cli.ts", import.meta.url));

function run(...args: string[]) {
  return spawnSync(process.execPath, ["--import", "tsx", entrypoint, ...args], {
    encoding: "utf8",
    timeout: 10_000,
  });
}

describe("fenrir CLI", () => {
  it("lists all four commands and exits successfully for --help", () => {
    const result = run("--help");
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    for (const command of ["dispatch", "watch", "status", "doctor"]) {
      expect(result.stdout).toContain(command);
    }
    expect(result.stderr).toBe("");
  });

  it.each(["dispatch", "watch", "status", "doctor"])(
    "returns the stub error for %s",
    (command) => {
      const result = run(command);
      expect(result.status).toBe(1);
      expect(result.stderr).toBe(`${command}: not implemented\n`);
      expect(result.stdout).toBe("");
    },
  );

  it.each([
    ["unknown"],
    ["--unknown"],
    ["status", "--unknown"],
    ["status", "extra"],
    [],
  ])("uses exit 1 for usage errors (%j)", (...args) => {
    const result = run(...args);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Usage:");
  });
});
