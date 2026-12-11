import { git } from "./store.js";

/** The most git output one review attaches; above it, dispatch fails clearly. */
export const MAX_REVIEW_INPUT = 16 * 1024 * 1024;

/**
 * Checks `--attach-diff <base>` before any run state is written: it must name
 * a commit, and it may not look like an option.
 */
export async function validateDiffBase(
  cwd: string,
  base: string,
): Promise<void> {
  if (!base.trim() || base.startsWith("-"))
    throw new Error(
      `Invalid --attach-diff base "${base}". Name a branch, tag or commit, for example main.`,
    );
  try {
    await git(
      "git",
      [
        "rev-parse",
        "--verify",
        "--quiet",
        "--end-of-options",
        `${base}^{commit}`,
      ],
      { cwd, windowsHide: true },
    );
  } catch {
    throw new Error(
      `--attach-diff base "${base}" is not a commit in this repository. Name a branch, tag or commit, for example main.`,
    );
  }
}

/** A Markdown fence longer than any backtick run in `text`, so the text cannot close it. */
export function fenceFor(text: string): string {
  // One pass: a diff can hold more runs than a call can take as arguments.
  let longest = 0;
  for (const match of text.matchAll(/`+/g))
    longest = Math.max(longest, match[0].length);
  return "`".repeat(Math.max(3, longest + 1));
}

function block(title: string, command: string, output: string): string {
  const body = output.trimEnd() || "(empty)";
  const fence = fenceFor(body);
  return `### ${title}\n\n\`${command}\`\n\n${fence}\n${body}\n${fence}`;
}

async function run(worktree: string, args: string[]): Promise<string> {
  try {
    const { stdout } = await git("git", args, {
      cwd: worktree,
      windowsHide: true,
      maxBuffer: MAX_REVIEW_INPUT,
      encoding: "utf8",
    });
    return stdout;
  } catch (error) {
    const detail = error as NodeJS.ErrnoException & { code?: string };
    if (detail.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER")
      throw new Error(
        `git ${args[0]} output is larger than ${MAX_REVIEW_INPUT / 1024 / 1024} MiB. Review a smaller range, or let the reviewer read the files.`,
      );
    throw new Error(
      `git ${args.join(" ")} failed in ${worktree}: ${detail.message}`,
    );
  }
}

/**
 * The review inputs a reviewer that cannot run git needs, as a prompt
 * section: the worktree status, the commits since `base` with their files,
 * and the full diff. Nothing is written to the worktree.
 */
export async function reviewInputs(
  worktree: string,
  base: string,
): Promise<string> {
  const status = await run(worktree, ["status", "--short"]);
  const log = await run(worktree, [
    "log",
    "--stat",
    "--no-color",
    "--end-of-options",
    `${base}..HEAD`,
  ]);
  const diff = await run(worktree, [
    "diff",
    "--no-color",
    "--end-of-options",
    `${base}...HEAD`,
  ]);
  return [
    "## Review inputs",
    "",
    `Attached by fenrir for the range ${base}...HEAD. Review these instead of running git.`,
    "",
    block("Worktree status", "git status --short", status),
    "",
    block("Commits", `git log --stat ${base}..HEAD`, log),
    "",
    block("Diff", `git diff ${base}...HEAD`, diff),
    "",
  ].join("\n");
}
