import { execFile } from "node:child_process";
import { mkdtemp, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  fenceFor,
  reviewInputs,
  validateDiffBase,
} from "../src/run/review-inputs.js";

const exec = promisify(execFile);
let repo: string;
const git = (...args: string[]) => exec("git", args, { cwd: repo });

beforeEach(async () => {
  repo = await realpath(await mkdtemp(join(tmpdir(), "fenrir-review-")));
  await git("init", "-b", "main");
  await git("config", "user.email", "dev@example.com");
  await git("config", "user.name", "Dev");
  await writeFile(join(repo, "a.md"), "first\n");
  await git("add", ".");
  await git("commit", "-m", "base");
  await git("switch", "-c", "feat/x");
  // A diff that itself contains a long backtick run must not close the fence.
  await writeFile(join(repo, "a.md"), "first\n``````\nnot the end\n");
  await git("commit", "-am", "change with backticks");
});

afterEach(async () => {
  await rm(repo, { recursive: true, force: true });
});

describe("review inputs", () => {
  it("fences text with more backticks than any run inside it", () => {
    expect(fenceFor("plain")).toBe("```");
    expect(fenceFor("a ```` b")).toBe("`````");
  });

  it("fences diffs with very many backtick runs", () => {
    // More runs than a function call can take as spread arguments.
    expect(fenceFor("`a`\n".repeat(300_000))).toBe("```");
  });

  it("refuses option-like and unknown bases", async () => {
    await expect(validateDiffBase(repo, "--output=x")).rejects.toThrow(
      /Invalid --attach-diff base/,
    );
    await expect(validateDiffBase(repo, "no-such-branch")).rejects.toThrow(
      /is not a commit/,
    );
    await expect(validateDiffBase(repo, "main")).resolves.toBeUndefined();
  });

  it("attaches status, commits and diff without writing to the worktree", async () => {
    const before = await readdir(repo);
    const text = await reviewInputs(repo, "main");
    expect(await readdir(repo)).toEqual(before);
    expect(text).toContain("## Review inputs");
    expect(text).toContain("### Worktree status");
    expect(text).toContain("(empty)");
    expect(text).toContain("change with backticks");
    expect(text).toContain("+not the end");
    // The diff's fence is longer than the six-backtick run inside it, and closes it.
    const diff = text.slice(text.indexOf("### Diff")).split("\n");
    const fences = diff.filter((line) => /^`{3,}$/.test(line));
    expect(fences).toHaveLength(2);
    expect(fences[0]?.length).toBeGreaterThan(6);
    expect(fences[1]).toBe(fences[0]);
  });
});
