import { describe, expect, it } from "vitest";
import { cli } from "./helpers/cli.js";

describe("fenrir CLI", () => {
  it("lists every command and exits successfully for --help", async () => {
    const result = await cli(["--help"], process.cwd());
    expect(result.code).toBe(0);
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

  it("lists --out in the board help", async () => {
    const result = await cli(["board", "--help"], process.cwd());
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("--out <file>");
    expect(result.stdout).toContain("write it to a static file");
  });

  it("exits 1 with the reason when --out cannot be used", async () => {
    const result = await cli(
      ["board", "--out", "board.html", "--port", "0"],
      process.cwd(),
    );
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("Pass --out or --port, not both.");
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
  ])("uses exit 1 for usage errors (%j)", async (...args) => {
    const result = await cli(args, process.cwd());
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("Usage:");
  });
});
