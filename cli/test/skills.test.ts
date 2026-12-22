import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { parseBatch } from "../src/commands/batch.js";
import { within } from "./helpers/timing.js";

// Guards for the skills shipped in this repository: every SKILL.md must have
// parseable frontmatter, and every `fenrir <command> --flag` a skill names must
// exist in the CLI.

const repo = fileURLToPath(new URL("../..", import.meta.url));
const skillsDir = join(repo, "skills");
const entrypoint = fileURLToPath(new URL("../src/cli.ts", import.meta.url));

function markdownFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return markdownFiles(path);
    return name.endsWith(".md") ? [path] : [];
  });
}

const skillFiles = readdirSync(skillsDir)
  .map((name) => join(skillsDir, name, "SKILL.md"))
  .filter((path) => statSync(path, { throwIfNoEntry: false })?.isFile());

/** CLI commands the skill may name; `task` and `host` have subcommands. */
const commands = [
  "dispatch",
  "watch",
  "status",
  "doctor",
  "mark",
  "board",
  "setup",
  "task add",
  "task set",
  "task batch",
  "host start",
  "host wait",
  "host check",
  "host answer",
  "host resume",
  "host stop",
];

function helpFlags(command: string): Set<string> {
  const result = spawnSync(
    process.execPath,
    ["--import", "tsx", entrypoint, ...command.split(" "), "--help"],
    { encoding: "utf8", timeout: within(0.8) },
  );
  expect(result.status, `fenrir ${command} --help failed`).toBe(0);
  return new Set(result.stdout.match(/--[a-z][a-z-]*/g) ?? []);
}

/** Every `fenrir <command> [--flag]` the fenrir skill names, with its file. */
function skillUses() {
  const uses: { file: string; command: string; flags: string[] }[] = [];
  for (const file of markdownFiles(join(skillsDir, "fenrir"))) {
    const text = readFileSync(file, "utf8");
    for (const line of text.matchAll(
      /(?:^[ \t]*|`)fenrir ([a-z]+)((?: [^`\n]*)?)/gm,
    )) {
      let command = line[1] ?? "";
      let rest = line[2] ?? "";
      const sub = /^ ([a-z]+)/.exec(rest);
      if ((command === "task" || command === "host") && sub) {
        command = `${command} ${sub[1]}`;
        rest = rest.slice(sub[0].length);
      }
      uses.push({
        file: relative(repo, file),
        command,
        flags: rest.match(/(?<=[\s[])--[a-z][a-z-]*/g) ?? [],
      });
    }
  }
  return uses;
}

const uses = skillUses();

describe("skills", () => {
  it.each(skillFiles.map((path) => [relative(repo, path), path]))(
    "%s has valid frontmatter with name and description",
    (_name, path) => {
      const match = /^---\n([\s\S]*?)\n---\n/.exec(readFileSync(path, "utf8"));
      expect(
        match,
        "SKILL.md must start with a --- frontmatter block",
      ).not.toBeNull();
      let data: unknown;
      expect(() => {
        data = parse(match?.[1] ?? "");
      }, "Frontmatter is not valid YAML. Quote values containing ': ' or use a block scalar (description: >-).").not.toThrow();
      expect(data).toMatchObject({
        name: expect.any(String),
        description: expect.any(String),
      });
    },
  );

  it("names only fenrir commands that exist in the CLI", () => {
    const unknown = uses
      .filter(({ command }) => !commands.includes(command))
      .map(
        ({ file, command }) => `${file}: unknown command "fenrir ${command}"`,
      );
    expect(
      unknown,
      "Skill text names CLI commands that do not exist. Fix the skill, or add the command to the CLI and to `commands` in this test.",
    ).toEqual([]);
    expect(uses.length).toBeGreaterThan(0);
  });

  // One case per command: each help call gets its own time budget.
  it.each(commands)("names only flags that fenrir %s has", (command) => {
    const named = uses.filter((use) => use.command === command);
    if (named.length === 0) return;
    const available = helpFlags(command);
    const unknown = named.flatMap(({ file, flags }) =>
      flags
        .filter((flag) => !available.has(flag))
        .map((flag) => `${file}: "fenrir ${command}" has no ${flag}`),
    );
    expect(
      unknown,
      "Skill text names CLI flags that do not exist. Fix the skill or the CLI so they match `fenrir <command> --help`.",
    ).toEqual([]);
  });

  it("shows only batches that the CLI can parse", () => {
    const batches = [
      ...markdownFiles(join(skillsDir, "fenrir")),
      join(repo, "docs", "cli.md"),
    ].flatMap((path) =>
      [
        ...readFileSync(path, "utf8").matchAll(
          /^fenrir task batch[^\n]*<<'EOF'\r?\n([\s\S]*?)^EOF\r?$/gm,
        ),
      ].map((match) => ({ file: relative(repo, path), text: match[1] ?? "" })),
    );
    expect(new Set(batches.map(({ file }) => file)).size).toBeGreaterThan(1);
    expect(
      batches.flatMap(({ file, text }) =>
        parseBatch(text).problems.map(
          ({ line, message }) => `${file}: batch line ${line}: ${message}`,
        ),
      ),
      "A documented `fenrir task batch` example is invalid. Write each line like the single command, without `fenrir`, `task` and `--run`.",
    ).toEqual([]);
  });
});
