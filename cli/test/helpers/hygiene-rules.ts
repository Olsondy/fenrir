/** Rules for the source text of `cli/test/*.test.ts`; test-hygiene.test.ts applies them. */

export interface HygieneRule {
  title: string;
  /** What to do about a finding. */
  fix: string;
  /** Line numbers of the findings, in order. */
  find(source: string): number[];
}

/** After these a slash starts a regular expression; elsewhere it divides. */
const beforeRegex =
  /(?:^|[(,=:[!&|?{};+\-*%~^<>]|\b(?:return|typeof|case))\s*$/;

/**
 * The source with comments blanked, and with `strings` also the text of
 * strings, templates and regular expressions. Offsets and line numbers stay
 * the same. A template tagged `code` is an example in a test of these rules,
 * not code of the file, and is always blanked.
 */
function blank(source: string, options: { strings: boolean }): string {
  const out = source.split("");
  let at = 0;
  const erase = (from: number, to: number) => {
    for (let index = from; index < Math.min(to, out.length); index += 1)
      if (out[index] !== "\n") out[index] = " ";
  };
  /** Moves past the closing delimiter, which `at` does not point at yet. */
  const skipTo = (close: string) => {
    let inClass = false;
    while (at < source.length) {
      const char = source[at];
      if (char === "\\") at += 2;
      else if (char === "\n") return;
      else if (char === close && !inClass) {
        at += 1;
        return;
      } else {
        if (close === "/" && char === "[") inClass = true;
        if (char === "]") inClass = false;
        at += 1;
      }
    }
  };
  const template = (example: boolean) => {
    let from = at;
    const eraseText = () => {
      if (options.strings || example) erase(from, at);
    };
    while (at < source.length) {
      if (source[at] === "\\") at += 2;
      else if (source[at] === "`") {
        eraseText();
        at += 1;
        return;
      } else if (source.startsWith("${", at) && !example) {
        eraseText();
        at += 2;
        code(true);
        from = at;
      } else at += 1;
    }
    eraseText();
  };
  const code = (nested: boolean) => {
    let braces = 0;
    while (at < source.length) {
      const from = at;
      const char = source[at] as string;
      if (source.startsWith("//", at)) {
        const end = source.indexOf("\n", at);
        at = end < 0 ? source.length : end;
        erase(from, at);
      } else if (source.startsWith("/*", at)) {
        const end = source.indexOf("*/", at + 2);
        at = end < 0 ? source.length : end + 2;
        erase(from, at);
      } else if (char === '"' || char === "'") {
        at += 1;
        skipTo(char);
        if (options.strings) erase(from + 1, at - 1);
      } else if (char === "`") {
        at += 1;
        template(/\bcode$/.test(source.slice(Math.max(0, from - 5), from)));
      } else if (
        char === "/" &&
        beforeRegex.test(out.slice(Math.max(0, at - 200), at).join(""))
      ) {
        at += 1;
        skipTo("/");
        if (options.strings) erase(from + 1, at - 1);
      } else {
        at += 1;
        if (char === "{") braces += 1;
        if (char === "}") {
          if (nested && braces === 0) return;
          braces -= 1;
        }
      }
    }
  };
  code(false);
  return out.join("");
}

function lineAt(source: string, index: number): number {
  return source.slice(0, index).split("\n").length;
}

function matchLines(source: string, pattern: RegExp): number[] {
  const text = blank(source, { strings: false });
  return [...text.matchAll(pattern)].map((match) => lineAt(text, match.index));
}

/** A call's own arguments: up to its closing parenthesis, without nested ones. */
function ownArguments(text: string, open: number): string {
  let depth = 0;
  let own = "";
  for (let index = open; index < text.length; index += 1) {
    const char = text[index] as string;
    if (char === ")") depth -= 1;
    if (depth === 0 && index > open) return own;
    if (depth === 1) own += char;
    if (char === "(") depth += 1;
  }
  return own;
}

const starters = "spawnSync|spawn|execFileSync|execFile|execSync|exec|fork";
const childProcessModule = "(?:cp|child_?[pP]rocess)";

/** Names that start a child process in this file, also as aliases or promisified. */
function starterNames(source: string, text: string): string[] {
  // A bare `exec` counts only when it is imported; any other could be a local name.
  const names = new Set(starters.split("|").filter((name) => name !== "exec"));
  const aliased = blank(source, { strings: false });
  for (const [, list = ""] of aliased.matchAll(
    /import\s*\{([^}]*)\}\s*from\s*["'](?:node:)?child_process["']/g,
  )) {
    for (const entry of list.split(",")) {
      const [name = "", alias = name] = entry.trim().split(/\s+as\s+/);
      if (starters.split("|").includes(name)) names.add(alias);
    }
  }
  const member = new RegExp(`^${childProcessModule}\\.(?:${starters})$`);
  for (const [, name = "", promisified = ""] of text.matchAll(
    /\b([\w$]+)\s*=\s*promisify\s*\(\s*([\w$.]+)/g,
  ))
    if (names.has(promisified) || member.test(promisified)) names.add(name);
  return [...names].map((name) => name.replaceAll("$", "\\$"));
}

const directoryOption = `(?:["']-[cC]["']\\s*,\\s*[^,]+,\\s*)*`;

export const gitInit: HygieneRule = {
  title: "no git init in a test file",
  fix: "create the repository with createRepoTemplate from helpers/git-repo.ts",
  find: (source) =>
    matchLines(
      source,
      new RegExp(
        [
          // git("init", ...) and git(["init", ...])
          `\\bgit\\s*\\(\\s*\\[?\\s*${directoryOption}["']init["']`,
          // exec("git", ["init", ...])
          `["'\`]git["'\`]\\s*,\\s*\\[\\s*${directoryOption}["']init["']`,
          // execSync("git init")
          `["'\`]git\\s+init\\b`,
        ].join("|"),
        "g",
      ),
    ),
};

export const cliStart: HygieneRule = {
  title: "src/cli.ts is started only through helpers/cli.ts",
  fix: "run it with cli() from helpers/cli.ts, or call the command function",
  find: (source) =>
    matchLines(source, /\bsrc[\\/]+cli\.[jt]s\b|["'`]cli\.[jt]s["'`]/g),
};

/** `import type { A } from "x"` and `import { type A, type B } from "x"`. */
const typeOnlyImport =
  /\bimport\s+(?:type\b[^;"']*|\{\s*type\s[^,{}]*(?:,\s*(?:type\s[^,{}]*)?)*\}\s*)from\s*["'][^"']*["']/g;

export const cliProcess: HygieneRule = {
  title: "only named files start the CLI as a process",
  fix: "call the command function, or name this file as one that needs a process",
  find(source) {
    const text = blank(source, { strings: false }).replace(
      typeOnlyImport,
      (statement) => statement.replace(/[^\n]/g, " "),
    );
    const projects = ["project"];
    for (const [, name = ""] of text.matchAll(
      /([\w$]+)\s*=\s*setupDispatchProject\s*\(/g,
    ))
      projects.push(name.replaceAll("$", "\\$"));
    const names = projects.join("|");
    return matchLines(
      text,
      new RegExp(
        [
          `\\bhelpers/cli\\.[jt]s\\b`,
          `(?<![\\w$])(?:${names})\\s*\\.\\s*cli\\b`,
          `\\{[^{}]*\\bcli\\b[^{}]*\\}\\s*=\\s*(?:${names}|setupDispatchProject)\\b`,
        ].join("|"),
        "g",
      ),
    );
  },
};

export const hiddenWindow: HygieneRule = {
  title: "every child process is started with windowsHide: true",
  fix: "write windowsHide: true in the options of this very call",
  find(source) {
    const text = blank(source, { strings: true });
    const names = starterNames(source, text).join("|");
    // A name after a dot is a method, except on the child_process module.
    const call = new RegExp(
      `(?:(?<![\\w$.]|\\bfunction\\s+)(?:${names})|\\b${childProcessModule}\\s*\\.\\s*(?:${starters}))\\s*\\(`,
      "g",
    );
    return [...text.matchAll(call)]
      .filter(
        (match) =>
          !/\bwindowsHide\s*:\s*true\b/.test(
            ownArguments(text, match.index + match[0].length - 1),
          ),
      )
      .map((match) => lineAt(text, match.index));
  },
};
