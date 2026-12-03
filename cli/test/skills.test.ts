import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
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

function helpFlags(command: string): Set<string> {
  const result = spawnSync(
    process.execPath,
    ["--import", "tsx", entrypoint, command, "--help"],
    // Four help calls share one test: each stays under a quarter of the budget.
    { encoding: "utf8", timeout: within(0.2) },
  );
  expect(result.status, `fenrir ${command} --help failed`).toBe(0);
  return new Set(result.stdout.match(/--[a-z][a-z-]*/g) ?? []);
}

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

  it("names only fenrir commands and flags that exist in the CLI", () => {
    const fenrirSkill = join(skillsDir, "fenrir");
    const uses: { file: string; command: string; flags: string[] }[] = [];
    for (const file of markdownFiles(fenrirSkill)) {
      const text = readFileSync(file, "utf8");
      for (const line of text.matchAll(
        /(?:^[ \t]*|`)fenrir ([a-z]+)((?: [^`\n]*)?)/gm,
      )) {
        const flags = (line[2] ?? "").match(/(?<=[\s[])--[a-z][a-z-]*/g) ?? [];
        uses.push({
          file: relative(repo, file),
          command: line[1] ?? "",
          flags,
        });
      }
    }
    const known = new Map<string, Set<string>>();
    for (const command of ["dispatch", "watch", "status", "doctor"]) {
      known.set(command, helpFlags(command));
    }
    const unknown = uses.flatMap(({ file, command, flags }) => {
      const available = known.get(command);
      if (!available) return [`${file}: unknown command "fenrir ${command}"`];
      return flags
        .filter((flag) => !available.has(flag))
        .map((flag) => `${file}: "fenrir ${command}" has no ${flag}`);
    });
    expect(
      unknown,
      "Skill text names CLI commands or flags that do not exist. Fix the skill or the CLI so they match `fenrir <command> --help`.",
    ).toEqual([]);
    expect(uses.length).toBeGreaterThan(0);
  });
});
