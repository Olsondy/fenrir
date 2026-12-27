import { describe, expect, it } from "vitest";
import { cli } from "./helpers/cli.js";

describe("fenrir CLI", () => {
  it("documents new sessions and automatic hand-over in dispatch help", async () => {
    const result = await cli(["dispatch", "--help"], process.cwd());
    expect(result.code).toBe(0);
    const help = result.stdout.replace(/\s+/g, " ");
    expect(help).toContain("--new-session");
    expect(help).toContain("requires --resume");
    expect(help).toContain("directory or provider changed");
  });
  it("lists every command and exits successfully for --help", async () => {
    const result = await cli(["--help"], process.cwd());
    expect(result.code).toBe(0);
    for (const command of [
      "dispatch",
      "watch",
      "status",
      "doctor",
      "task",
      "ticket",
      "mark",
      "board",
    ]) {
      expect(result.stdout).toContain(command);
    }
    expect(result.stdout).toContain('First use: run "fenrir setup"');
    expect(result.stderr).toBe("");
  });

  it("prints the package version", async () => {
    const result = await cli(["--version"], process.cwd());
    expect(result.code).toBe(0);
    expect(result.stdout.trim()).toMatch(/^\d+\.\d+\.\d+/);
  });

  it("lists --out in the board help", async () => {
    const result = await cli(["board", "--help"], process.cwd());
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("--out <file>");
    expect(result.stdout).toContain("write it to a static file");
  });

  it("documents the narrow ticket create interface", async () => {
    const result = await cli(["ticket", "create", "--help"], process.cwd());
    expect(result.code).toBe(0);
    for (const option of [
      "--run <id>",
      "--task <task>",
      "--title <text>",
      "--body-file <file>",
      "--parent <n>",
    ])
      expect(result.stdout).toContain(option);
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
