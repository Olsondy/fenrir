import { stat } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { GhRunner } from "../board/github.js";
import type { Task } from "../events/tasks.js";
import { git } from "../run/store.js";
import type { HostRecord } from "./state.js";

/** Local sub-ticket branches must be clean and contained in the parent's latest commit. */
export async function subTicketReasons(
  root: string,
  host: Pick<HostRecord, "branch" | "head">,
  tasks: readonly Task[],
): Promise<string[]> {
  const parent = await git(
    "git",
    ["rev-parse", "--verify", "--quiet", `refs/heads/${host.branch}^{commit}`],
    { cwd: root },
  ).then(
    ({ stdout }) => stdout.trim(),
    () => host.head,
  );
  const reasons: string[] = [];
  for (const task of tasks) {
    if (task.branch === null || task.status === "dropped") continue;
    const exists = await succeeds(root, [
      "show-ref",
      "--verify",
      "--quiet",
      `refs/heads/${task.branch}`,
    ]);
    if (!exists) continue;
    if (
      !(await succeeds(root, [
        "merge-base",
        "--is-ancestor",
        `refs/heads/${task.branch}`,
        parent,
      ]))
    )
      reasons.push(
        `Task ${task.id}: branch ${task.branch} is not merged into ${host.branch}. Merge it and check again.`,
      );
    const worktree = join(root, ".worktree", task.branch);
    const present = await stat(join(worktree, ".git")).then(
      () => true,
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT" || error.code === "ENOTDIR") return false;
        throw error;
      },
    );
    if (
      present &&
      (
        await git("git", ["status", "--porcelain"], { cwd: worktree })
      ).stdout.trim()
    )
      reasons.push(
        `Task ${task.id}: branch ${task.branch} has uncommitted changes. Commit or discard them and check again.`,
      );
  }
  return reasons;
}

const pullRequestsSchema = z.array(
  z.object({
    number: z.number().int().positive(),
    state: z.enum(["OPEN", "CLOSED", "MERGED"]),
    url: z.string(),
    headRefOid: z.string(),
    baseRefName: z.string(),
    isCrossRepository: z.boolean(),
    statusCheckRollup: z
      .array(
        z.object({
          name: z.string().optional(),
          context: z.string().optional(),
          status: z.string().nullish(),
          conclusion: z.string().nullish(),
          state: z.string().nullish(),
        }),
      )
      .nullable(),
  }),
);

export interface PullRequest {
  number: number;
  state: "OPEN" | "CLOSED" | "MERGED";
  url: string;
  head: string;
  base: string;
  checks: { name: string; result: "pending" | "passed" | "failed" }[];
}

export interface MergeFacts {
  head: string;
  merged: boolean;
  /** The feature worktree has uncommitted changes. */
  dirty: boolean;
  /** The branch's open pull request, else its newest one; null without GitHub or without one. */
  pr: PullRequest | null;
}

const PASSED = new Set(["SUCCESS", "NEUTRAL", "SKIPPED"]);

/** A check run has a status and a conclusion; a commit status has only a state. */
function checkResult(check: {
  status?: string | null | undefined;
  conclusion?: string | null | undefined;
  state?: string | null | undefined;
}): "pending" | "passed" | "failed" {
  const outcome = check.conclusion || check.state;
  if (check.status && check.status !== "COMPLETED") return "pending";
  if (!outcome || outcome === "PENDING" || outcome === "EXPECTED")
    return "pending";
  return PASSED.has(outcome) ? "passed" : "failed";
}

/** The branch's pull requests: the open one first, then the newest. */
export async function pullRequests(
  gh: GhRunner,
  branch: string,
): Promise<PullRequest[]> {
  const output = await gh(
    [
      "pr",
      "list",
      "--head",
      branch,
      "--state",
      "all",
      "--limit",
      "20",
      "--json",
      "number,state,url,headRefOid,baseRefName,isCrossRepository,statusCheckRollup",
    ],
    "",
  );
  return pullRequestsSchema
    .parse(JSON.parse(output))
    .filter((pr) => !pr.isCrossRepository)
    .sort(
      (a, b) =>
        Number(b.state === "OPEN") - Number(a.state === "OPEN") ||
        b.number - a.number,
    )
    .map((pr) => ({
      number: pr.number,
      state: pr.state,
      url: pr.url,
      head: pr.headRefOid,
      base: pr.baseRefName,
      checks: (pr.statusCheckRollup ?? []).map((check) => ({
        name: check.name ?? check.context ?? "check",
        result: checkResult(check),
      })),
    }));
}

export interface BranchStatus extends MergeFacts {
  base: string;
  github: boolean;
  behind: number | null;
}

/** Read outside the state lock: GitHub's comparison works without strict protection. */
export async function branchStatus(
  options: Parameters<typeof mergeFacts>[0],
): Promise<BranchStatus> {
  const facts = await mergeFacts(options);
  const base = facts.pr?.base ?? options.base;
  const behind =
    options.gh && !facts.pr
      ? null
      : await commitsBehind({
          root: options.root,
          branch: options.branch,
          base,
          head: facts.pr?.head ?? facts.head,
          gh: options.gh,
        });
  return { ...facts, base, github: options.gh !== null, behind };
}

/** Compare the current base with the PR head, or with the local branch without GitHub. */
export async function commitsBehind(options: {
  root: string;
  branch: string;
  base: string;
  head: string;
  gh: GhRunner | null;
}): Promise<number> {
  let output: string;
  if (options.gh) {
    output = await options.gh(
      [
        "api",
        `repos/{owner}/{repo}/compare/${encodeURIComponent(options.base)}...${options.head}?per_page=1`,
        "--jq",
        ".behind_by",
      ],
      "",
    );
  } else {
    output = (
      await git(
        "git",
        ["rev-list", "--count", `${options.branch}..${options.base}`],
        { cwd: options.root },
      )
    ).stdout;
  }
  if (
    !/^\d+$/.test(output.trim()) ||
    !Number.isSafeInteger(Number(output.trim()))
  )
    throw new Error(
      `${options.gh ? "GitHub returned an invalid behind_by" : "Git returned an invalid behind"} count. Retry the check.`,
    );
  return Number(output.trim());
}

export function behindReason(behind: number, base: string): string {
  return `The branch is ${behind} ${behind === 1 ? "commit" : "commits"} behind base ${base}. The host must merge the base into the branch and verify again. A pull request also needs the push and passing checks.`;
}

/** Why the branch cannot be merged now; empty when it can. */
export function checkReasons(status: BranchStatus): string[] {
  const reasons: string[] = [];
  const { pr } = status;
  if (status.github) {
    if (!pr) reasons.push("There is no pull request. Open one before merging.");
    else {
      if (pr.state !== "OPEN")
        reasons.push(
          `Pull request #${pr.number} is ${pr.state.toLowerCase()}.`,
        );
      if (pr.head !== status.head)
        reasons.push(
          `Pull request head ${pr.head} is not the branch's last commit ${status.head}. Push the branch.`,
        );
      for (const result of ["pending", "failed"] as const) {
        const checks = pr.checks.filter((check) => check.result === result);
        if (checks.length)
          reasons.push(
            `Checks ${result}: ${checks.map((check) => check.name).join(", ")}.`,
          );
      }
    }
  }
  if (status.behind) reasons.push(behindReason(status.behind, status.base));
  if (status.dirty)
    reasons.push("The feature worktree has uncommitted changes.");
  return reasons;
}

async function succeeds(root: string, args: string[]): Promise<boolean> {
  return git("git", args, { cwd: root }).then(
    () => true,
    () => false,
  );
}

/** Whether the run's branch is merged, and what stands in the way. */
export async function mergeFacts(options: {
  root: string;
  branch: string;
  base: string;
  baseCommit: string;
  /** The branch's last known commit, used once the branch is gone. */
  head: string;
  /** Null when the project has no GitHub remote. */
  gh: GhRunner | null;
}): Promise<MergeFacts> {
  const { root, branch } = options;
  const head = await git(
    "git",
    ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}^{commit}`],
    { cwd: root },
  ).then(
    ({ stdout }) => stdout.trim(),
    () => options.head,
  );
  const worktree = join(root, ".worktree", branch);
  const present = await stat(join(worktree, ".git")).then(
    () => true,
    () => false,
  );
  const dirty =
    present &&
    (
      await git("git", ["status", "--porcelain"], { cwd: worktree })
    ).stdout.trim() !== "";
  const contains = (target: string) =>
    succeeds(root, ["merge-base", "--is-ancestor", head, target]);
  // Without a commit of its own the branch has nothing to merge.
  const unchanged = await contains(options.baseCommit);
  if (!options.gh) {
    const merged = unchanged || (await contains(options.base));
    return { head, merged, dirty, pr: null };
  }
  const all = await pullRequests(options.gh, branch);
  // GitHub may have added commits on top, for example by updating the branch.
  const included = async (pr: PullRequest) =>
    pr.head === head || (await contains(pr.head));
  let merged = unchanged;
  for (const pr of all)
    if (!merged && pr.state === "MERGED") merged = await included(pr);
  return { head, merged, dirty, pr: all[0] ?? null };
}
