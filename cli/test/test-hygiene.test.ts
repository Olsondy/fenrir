import { readdir, readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import {
  cliProcess,
  cliStart,
  gitInit,
  type HygieneRule,
  hiddenWindow,
} from "./helpers/hygiene-rules.js";

/** Marks an example: the rules do not read it as code of this file. */
const code = String.raw;

/** Every rule checks every test file, except the files listed for that rule. */
const rules: { rule: HygieneRule; listed: string[] }[] = [
  {
    rule: gitInit,
    listed: [],
  },
  {
    rule: cliStart,
    listed: [],
  },
  {
    rule: hiddenWindow,
    listed: [],
  },
  {
    rule: cliProcess,
    // Their subject is the CLI as a process; every other test calls functions.
    listed: [
      "cli-helper.test.ts",
      "dispatch-process.test.ts",
      "watch-process.test.ts",
      "events.test.ts",
      "host-start.test.ts",
      "task-batch.test.ts",
      "cli.test.ts",
      "doctor.test.ts",
      "skills.test.ts",
    ],
  },
];

function check(
  rule: HygieneRule,
  listed: string[],
  sources: Map<string, string>,
): string[] {
  const problems: string[] = [];
  for (const [file, source] of sources) {
    if (listed.includes(file)) continue;
    for (const line of rule.find(source))
      problems.push(`${file}:${line} breaks "${rule.title}": ${rule.fix}`);
  }
  for (const file of listed) {
    if (rule.find(sources.get(file) ?? "").length === 0)
      problems.push(
        `${file}:1 is listed for "${rule.title}" but has no finding: remove it from the list in test-hygiene.test.ts`,
      );
  }
  return problems;
}

describe("test hygiene", () => {
  it.each(rules)("$rule.title", async ({ rule, listed }) => {
    const directory = new URL("./", import.meta.url);
    const sources = new Map<string, string>();
    for (const file of await readdir(directory))
      if (file.endsWith(".test.ts"))
        sources.set(file, await readFile(new URL(file, directory), "utf8"));
    const problems = check(rule, listed, sources);
    expect(problems, problems.join("\n")).toEqual([]);
  });
});

describe("test hygiene rules", () => {
  it.each([
    code`exec("git", ["init", "-b", "main"])`,
    code`exec("git", ["-C", root, "init"])`,
    code`git("init", "-b", "main")`,
    code`git(["init"])`,
    code`execSync("git init -b main")`,
  ])("finds git init in %s", (source) => {
    expect(gitInit.find(source)).toEqual([1]);
  });

  it.each([
    code`createRepoTemplate({ files: {} })`,
    code`git("commit", "-m", "init")`,
    code`// git("init") is slow`,
    code`emit({ subtype: "init" })`,
  ])("finds no git init in %s", (source) => {
    expect(gitInit.find(source)).toEqual([]);
  });

  it("finds a direct start of the CLI", () => {
    for (const source of [
      code`new URL("../src/cli.ts", import.meta.url)`,
      code`join(root, "src", "cli.ts")`,
      code`import "../src/cli.js"`,
    ])
      expect(cliStart.find(source), source).toEqual([1]);
    for (const source of [
      code`import { cli } from "./helpers/cli.js"`,
      code`import { status } from "../src/commands/status.js"`,
    ])
      expect(cliStart.find(source), source).toEqual([]);
  });

  it("finds a use of the CLI process helper", () => {
    for (const source of [
      code`import { cli } from "./helpers/cli.js"`,
      code`project.cli(["status"])`,
      "project\n  .cli(['status'])",
      code`const { cli, root } = project`,
      code`const run = project.cli;`,
      code`const { cli } = setupDispatchProject()`,
      code`const suite = setupDispatchProject(); suite.cli(["status"])`,
      code`const suite = setupDispatchProject(); const { cli } = suite`,
      code`import { type CliResult, cli } from "./helpers/cli.js"`,
      code`import * as helper from "./helpers/cli.js"`,
      code`import type { A } from "./a.js"
import { cli } from "./helpers/cli.js"`,
    ])
      expect(cliProcess.find(source), source).toHaveLength(1);
    for (const source of [
      code`import type { CliResult } from "./helpers/cli.js"`,
      code`import type {
  CliResult,
} from "./helpers/cli.js"`,
      code`import { type CliResult } from "./helpers/cli.js"`,
      code`import { type CliResult, type CliProcessError, } from "./helpers/cli.js"`,
      code`suite.cli(["status"])`,
      code`project.dispatch({ run: "test" })`,
      code`const { root } = project`,
    ])
      expect(cliProcess.find(source), source).toEqual([]);
  });

  it.each(["spawn", "spawnSync", "execFile", "execFileSync", "fork"])(
    "wants windowsHide: true in the arguments of %s",
    (name) => {
      expect(
        hiddenWindow.find(`${name}(command, [], { windowsHide: true })`),
      ).toEqual([]);
      expect(hiddenWindow.find(`${name}(command, [])`)).toEqual([1]);
      expect(
        hiddenWindow.find(`${name}(command, [], { windowsHide: false })`),
      ).toEqual([1]);
    },
  );

  it.each([
    [
      "two neighbouring calls, only the second with the option",
      code`spawn(command, []);
spawn(command, [], { windowsHide: true });`,
      [1],
    ],
    [
      "two neighbouring calls, only the first with the option",
      code`spawn(command, [], { windowsHide: true });
spawn(command, []);`,
      [2],
    ],
    [
      "the option only in a nested call",
      code`spawn(
  command,
  await read(spawn(other, [], { windowsHide: true })),
);`,
      [1],
    ],
    [
      "the option only in a string or a comment",
      code`spawn(command, ["windowsHide: true"]); // windowsHide: true`,
      [1],
    ],
    [
      "parentheses in strings, templates and regular expressions",
      code`spawn(command, [")", /[/)]\)/.source, "\")"], { windowsHide: true });`,
      [],
    ],
    [
      "a promisified name",
      code`const run = promisify(execFile);
await run("git", ["status"]);
await run("git", ["status"], { cwd, windowsHide: true });`,
      [2],
    ],
    [
      "a promisified member of the module",
      code`const run = promisify(childProcess.execFile);
await run("git", ["status"]);`,
      [2],
    ],
    [
      "a promisified function that starts no process",
      code`const gunzip = promisify(zlib.gunzip);
await gunzip(input);`,
      [],
    ],
    [
      "an imported exec and an alias",
      code`import { exec, spawn as start } from "node:child_process";
exec("git status");
start("git", []);
start("git", [], { windowsHide: true });`,
      [2, 3],
    ],
    [
      "the child_process module as an object",
      code`childProcess.spawn(command, []);`,
      [1],
    ],
    [
      "calls that start no process",
      code`/a(b)/.exec(text);
function spawn(command) {}
const text = "spawn(command)";`,
      [],
    ],
  ])("checks each call on its own: %s", (_title, source, lines) => {
    expect(hiddenWindow.find(source)).toEqual(lines);
  });

  it("finds a call inside a template, and skips examples", () => {
    const tick = "`";
    const text = `${tick}(\${spawn(command, [])})${tick}`;
    expect(hiddenWindow.find(`write(${text})`)).toEqual([1]);
    expect(hiddenWindow.find(`write(code${text})`)).toEqual([]);
  });

  it("reports unlisted findings and stale list entries with file, line and fix", () => {
    const sources = new Map([
      ["new.test.ts", "\nspawn(command, []);"],
      ["old.test.ts", "spawn(command, []);"],
      ["clean.test.ts", ""],
    ]);
    const problems = check(
      hiddenWindow,
      ["old.test.ts", "clean.test.ts"],
      sources,
    );
    expect(problems).toHaveLength(2);
    expect(problems[0]).toContain("new.test.ts:2 ");
    expect(problems[0]).toContain(hiddenWindow.fix);
    expect(problems[1]).toContain("clean.test.ts:1 ");
    expect(problems[1]).toContain("remove it from the list");
  });
});
