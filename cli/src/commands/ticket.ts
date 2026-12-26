import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { z } from "zod";
import { detectRepo, GhError, type GhRunner, runGh } from "../board/github.js";
import { appendEvent, readEvents } from "../events/log.js";
import type { RunEvent } from "../events/schema.js";
import { reduceTasks } from "../events/tasks.js";
import { selectRun } from "../run/select.js";
import { projectPaths, validateId, withRunLock } from "../run/store.js";

const issueRef = z.object({
  number: z.number().int().positive(),
  url: z.string().startsWith("https://github.com/"),
});
const githubIssue = z.object({
  id: z.number().int().positive(),
  number: z.number().int().positive(),
  html_url: z.string().startsWith("https://github.com/"),
});
const listedIssue = githubIssue.extend({
  body: z.string().nullable(),
  pull_request: z.object({}).optional(),
});

export interface TicketCreateOptions {
  run: string;
  task: string;
  title: string;
  bodyFile: string;
  parent?: string;
}

function parentNumber(events: readonly RunEvent[], value?: string): number {
  if (value !== undefined) {
    const number = Number(value);
    if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(number))
      throw new Error("Pass a positive GitHub issue number with --parent <n>.");
    return number;
  }
  let issues: number[] = [];
  for (const event of events) {
    if (event.type === "phase.marked" && event.issues !== undefined)
      issues = [...new Set(event.issues)];
  }
  if (issues.length !== 1)
    throw new Error(
      "Pass --parent <n>: the run must record exactly one parent issue to omit it.",
    );
  return issues[0] as number;
}

function githubFailure(error: unknown): string {
  return error instanceof GhError
    ? error.message
    : "GitHub request failed. Retry or check gh access.";
}

/** Create or recover one sub-ticket, recording it before changing relationships. */
export async function ticketCreate(
  options: TicketCreateOptions,
  cwd = process.cwd(),
  dependencies: {
    gh?: GhRunner;
    repo?: () => Promise<string | null>;
    warn?: (message: string) => void;
  } = {},
): Promise<string> {
  validateId(options.task, "task");
  if (!options.title.trim()) throw new Error("Provide a non-empty --title.");
  let body: string;
  try {
    body = await readFile(resolve(cwd, options.bodyFile), "utf8");
  } catch {
    throw new Error("Cannot read --body-file. Provide a readable UTF-8 file.");
  }
  if (!body.trim()) throw new Error("Provide a non-empty --body-file.");

  const { root } = await projectPaths(cwd);
  const run = selectRun(root, options.run);
  const events = await readEvents(root, run);
  const tasks = reduceTasks(events);
  const task = tasks.find((entry) => entry.id === options.task);
  if (!task)
    throw new Error(
      `Unknown task "${options.task}". Add it with fenrir task add.`,
    );
  if (!task.branch?.trim())
    throw new Error(`Task "${task.id}" needs a branch. Add it with --branch.`);
  const parent = parentNumber(events, options.parent);
  const repo = await (dependencies.repo ?? (() => detectRepo(root)))();
  if (!repo)
    throw new Error(
      "This project has no GitHub remote. The task cards are the sub-tickets.",
    );

  const gh = dependencies.gh ?? runGh(root);
  const warn =
    dependencies.warn ?? ((message: string) => console.error(message));
  const base = `repos/${repo}/issues`;
  async function request<T>(
    method: "GET" | "POST",
    path: string,
    schema: z.ZodType<T>,
    input?: Record<string, unknown>,
  ): Promise<T> {
    const output = await gh(
      ["api", "--method", method, path, ...(input ? ["--input", "-"] : [])],
      input === undefined ? undefined : JSON.stringify(input),
    );
    try {
      return schema.parse(JSON.parse(output));
    } catch {
      throw new GhError(
        "api",
        "GitHub returned an invalid response. Retry later.",
      );
    }
  }

  let known = task.issue ? issueRef.parse(task.issue) : null;
  let databaseId: number | undefined;
  if (!known) {
    const marker = `<!-- fenrir:${run}/${task.id} -->`;
    const issues = await request(
      "GET",
      `${base}?state=all&sort=created&direction=desc&per_page=100`,
      z.array(listedIssue),
    );
    let found = issues.find(
      (issue) => !issue.pull_request && issue.body?.includes(marker),
    );
    if (!found) {
      try {
        found = {
          ...(await request("POST", base, githubIssue, {
            title: options.title,
            body: `${body}\n${marker}`,
          })),
          body: null,
        };
      } catch (error) {
        throw new Error(
          `${githubFailure(error)} Repeating the same command is safe; it finds an issue that may already have been created.`,
        );
      }
    }
    databaseId = found.id;
    known = { number: found.number, url: found.html_url };
    const issue = known;
    await withRunLock(root, async () => {
      const current = reduceTasks(await readEvents(root, run)).find(
        (entry) => entry.id === task.id,
      );
      if (!current) throw new Error(`Task "${task.id}" no longer exists.`);
      if (current.issue) {
        if (
          current.issue.number !== issue.number ||
          current.issue.url !== issue.url
        )
          throw new Error(
            `Task "${task.id}" already records another issue (#${current.issue.number}); #${issue.number} was not recorded. Check the task before retrying.`,
          );
        return;
      }
      await appendEvent(root, run, {
        type: "task.issue",
        source: "cli",
        task: task.id,
        issue: issue.number,
        url: issue.url,
      });
    });
  }

  const issue = known;
  try {
    const children = await request(
      "GET",
      `${base}/${parent}/sub_issues?per_page=100`,
      z.array(githubIssue),
    );
    if (
      !children.some(
        (child) =>
          child.number === issue.number && child.html_url === issue.url,
      )
    ) {
      databaseId ??= (
        await request("GET", `${base}/${issue.number}`, githubIssue)
      ).id;
      await request("POST", `${base}/${parent}/sub_issues`, githubIssue, {
        sub_issue_id: databaseId,
      });
    }
  } catch (error) {
    throw new Error(
      `${githubFailure(error)} Issue #${issue.number} ${issue.url} is recorded, but could not be linked under #${parent}. Repeating the same command links it.`,
    );
  }

  const blockers = reduceTasks(await readEvents(root, run)).filter(
    (entry) => task.after.includes(entry.id) && entry.issue !== null,
  );
  if (blockers.length) {
    let existing: z.infer<typeof githubIssue>[];
    try {
      existing = await request(
        "GET",
        `${base}/${issue.number}/dependencies/blocked_by?per_page=100`,
        z.array(githubIssue),
      );
    } catch (error) {
      for (const blocker of blockers)
        warn(
          `Warning: could not read blocked-by dependency #${blocker.issue?.number} for #${issue.number}. ${githubFailure(error)} Repeat the same command to retry.`,
        );
      return `#${issue.number} ${issue.url}`;
    }
    for (const blocker of blockers) {
      try {
        const dependency = issueRef.parse(blocker.issue);
        if (
          existing.some(
            (entry) =>
              entry.number === dependency.number &&
              entry.html_url === dependency.url,
          )
        )
          continue;
        const blocking = await request(
          "GET",
          `${base}/${dependency.number}`,
          githubIssue,
        );
        await request(
          "POST",
          `${base}/${issue.number}/dependencies/blocked_by`,
          githubIssue,
          {
            issue_id: blocking.id,
          },
        );
        existing.push(blocking);
      } catch (error) {
        warn(
          `Warning: could not add blocked-by dependency #${blocker.issue?.number} for #${issue.number}. ${githubFailure(error)} Repeat the same command to retry.`,
        );
      }
    }
  }
  return `#${issue.number} ${issue.url}`;
}
