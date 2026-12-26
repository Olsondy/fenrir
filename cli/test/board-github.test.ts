import {
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  realpath,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  detectRepo,
  GhError,
  type GhRunner,
  GitHubTracker,
  parseGitHubRemote,
  runGh,
} from "../src/board/github.js";
import type { RawIssue } from "../src/board/tickets.js";
import { scriptName, withPath } from "./helpers/platform.js";

const start = "2026-06-30T12:00:00.000Z";
const changedAt = "2026-06-30T12:01:00.000Z";
const minuteMs = 60 * 1000;

interface IssueFixture {
  number: number;
  title: string;
  state: RawIssue["state"];
  stateReason: RawIssue["stateReason"];
  url: string;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  labels: { nodes: { name: string; color?: string }[] };
  parent: { url: string } | null;
  subIssuesSummary: { total: number; completed: number };
  subIssues?: {
    nodes: IssueFixture[];
    pageInfo?: { hasNextPage: boolean; endCursor: string | null };
  };
  assignees: { nodes: { login: string }[] };
  blockedBy: { nodes: RawIssue["blockedBy"] };
  closedByPullRequestsReferences: { nodes: RawIssue["prs"] };
}

function issue(
  number: number,
  overrides: Partial<IssueFixture> = {},
): IssueFixture {
  return {
    number,
    title: `Garden task ${number}`,
    state: "OPEN",
    stateReason: null,
    url: `https://github.com/acme/garden/issues/${number}`,
    createdAt: start,
    updatedAt: start,
    closedAt: null,
    labels: { nodes: [] },
    parent: null,
    subIssuesSummary: { total: 0, completed: 0 },
    assignees: { nodes: [] },
    blockedBy: { nodes: [] },
    closedByPullRequestsReferences: { nodes: [] },
    ...overrides,
  };
}

function parent(number: number): { url: string } {
  return { url: `https://github.com/acme/garden/issues/${number}` };
}

function spec(number: number, children: IssueFixture[]): IssueFixture {
  return issue(number, {
    subIssuesSummary: { total: children.length, completed: 0 },
    subIssues: { nodes: children },
  });
}

interface Request {
  query: string;
  variables: Record<string, string | number | null>;
}

function operation(request: Request): "list" | "tree" | "comments" {
  if (request.query.includes("query BoardIssues")) return "list";
  if (request.query.includes("query BoardTree")) return "tree";
  if (request.query.includes("query BoardComments")) return "comments";
  throw new Error("Unexpected GraphQL query.");
}

class FakeGitHub {
  open: IssueFixture[] = [];
  closed: IssueFixture[] = [];
  pages: IssueFixture[][] | undefined;
  trees = new Map<number, IssueFixture>();
  treePages = new Map<string, IssueFixture>();
  /** Keyed by issue URL. */
  comments = new Map<string, { body: string; createdAt: string }[]>();
  missing = new Set<string>();
  calls: Request[] = [];
  error: GhError | undefined;
  failComments = false;
  invalid: string | undefined;

  gh: GhRunner = async (args, input) => {
    expect(args).toEqual(["api", "graphql", "--input", "-"]);
    expect(input).toBeDefined();
    const request = JSON.parse(input ?? "") as Request;
    this.calls.push(request);
    if (this.error) throw this.error;
    if (this.invalid !== undefined) return this.invalid;
    const kind = operation(request);
    if (kind === "list") {
      const index = Number(request.variables.cursor ?? 0);
      const pages = this.pages ?? [this.open];
      const more = index + 1 < pages.length;
      return JSON.stringify({
        data: {
          repository: {
            openIssues: {
              nodes: pages[index] ?? [],
              pageInfo: {
                hasNextPage: more,
                endCursor: more ? String(index + 1) : null,
              },
            },
            ...(index === 0 ? { closedIssues: { nodes: this.closed } } : {}),
          },
        },
      });
    }
    if (kind === "tree") {
      const url = String(request.variables.url);
      const cursor = request.variables.cursor;
      const tree = cursor
        ? this.treePages.get(`${url.split("/").pop()}:${cursor}`)
        : this.find(url);
      if (!tree?.subIssues) throw new Error(`No fictitious tree for ${url}.`);
      // Like GitHub for the one-level query: children come without their own sub-issues.
      const nodes = tree.subIssues.nodes.map(
        ({ subIssues: _, ...child }) => child,
      );
      return JSON.stringify({
        data: {
          resource: { ...tree, subIssues: { ...tree.subIssues, nodes } },
        },
      });
    }
    if (this.failComments) throw new GhError("network", "Fictitious failure.");
    const data = Object.fromEntries(
      Object.entries(request.variables)
        .filter(([key]) => /^u\d+$/.test(key))
        .map(([key, url]) => [
          `i${key.slice(1)}`,
          this.missing.has(String(url))
            ? null
            : { comments: { nodes: this.comments.get(String(url)) ?? [] } },
        ]),
    );
    return JSON.stringify({ data });
  };

  private find(url: string): IssueFixture | undefined {
    const search = (node: IssueFixture): IssueFixture | undefined =>
      node.url === url && node.subIssues
        ? node
        : node.subIssues?.nodes.reduce<IssueFixture | undefined>(
            (found, child) => found ?? search(child),
            undefined,
          );
    for (const tree of this.trees.values()) {
      const found = search(tree);
      if (found) return found;
    }
    return undefined;
  }

  requests(kind: "list" | "tree" | "comments"): Request[] {
    return this.calls.filter((request) => operation(request) === kind);
  }
}

function setup() {
  const fake = new FakeGitHub();
  let time = Date.parse(start);
  const repo = vi.fn(async () => "acme/garden");
  const tracker = new GitHubTracker(".", {
    gh: fake.gh,
    repo,
    now: () => new Date(time),
  });
  return {
    fake,
    repo,
    tracker,
    advance: (milliseconds: number) => {
      time += milliseconds;
    },
  };
}

function populate(fake: FakeGitHub) {
  const child = issue(11, { parent: parent(10) });
  const root = spec(10, [child]);
  fake.open = [root, child, issue(90, { updatedAt: changedAt }), issue(91)];
  fake.trees.set(10, root);
  return { root, child };
}

function treeNumber(request: Request): number {
  return Number(String(request.variables.url).split("/").pop());
}

function commentNumbers(request: Request): number[] {
  return Object.entries(request.variables)
    .filter(([key]) => /^u\d+$/.test(key))
    .map(([, value]) => Number(String(value).split("/").pop()));
}

describe("parseGitHubRemote", () => {
  it.each([
    "https://github.com/acme/garden",
    "https://github.com/acme/garden.git",
    "git@github.com:acme/garden.git",
    "git@github.com:acme/garden",
    "ssh://git@github.com/acme/garden.git",
    "ssh://git@github.com/acme/garden",
  ])("reads %s", (url) => {
    expect(parseGitHubRemote(url)).toBe("acme/garden");
  });

  it.each([
    "https://example.com/acme/garden.git",
    "git@example.com:acme/garden.git",
    "ssh://git@example.com/acme/garden.git",
    "https://github.com.example/acme/garden",
    "https://github.com/acme/garden/issues",
    "https://github.com/acme/garden?token=fictitious",
    "file:///acme/garden",
    "http://github.com/acme/garden",
    "not a remote",
  ])("rejects %s", (url) => {
    expect(parseGitHubRemote(url)).toBeNull();
  });
});

describe("GitHubTracker", () => {
  it("resolves a non-GitHub repository once without calling gh", async () => {
    const gh = vi.fn<GhRunner>();
    const repo = vi.fn(async () => null);
    const tracker = new GitHubTracker(".", { gh, repo });
    for (const result of [await tracker.poll(), await tracker.poll()]) {
      expect(result).toEqual({
        status: {
          state: "not-github",
          repo: null,
          synced_at: null,
          error: null,
        },
        specs: [],
        loose: [],
        issues: [],
        details: new Map(),
      });
    }
    expect(repo).toHaveBeenCalledTimes(1);
    expect(gh).not.toHaveBeenCalled();
  });

  it("lists on every poll, caches unchanged specs and comments, and returns ordinary tickets", async () => {
    const { fake, repo, tracker } = setup();
    populate(fake);
    const first = await tracker.poll();
    expect(first.status).toEqual({
      state: "ok",
      repo: "acme/garden",
      synced_at: start,
      error: null,
    });
    expect(first.specs.map((entry) => entry.number)).toEqual([10]);
    expect(first.loose.map((entry) => entry.number)).toEqual([90, 91]);
    expect(first.issues.map((entry) => entry.number)).toEqual([90, 91]);
    expect(first.details.get(10)?.tasks[0]).toMatchObject({
      id: "#11",
      status: "ready",
      ticket: { labels: [], cycle: 0, markers: [] },
    });
    expect(fake.requests("tree")).toHaveLength(1);
    expect(fake.requests("comments")).toHaveLength(1);
    expect(commentNumbers(fake.requests("comments")[0] as Request)).toEqual([
      11,
    ]);
    const second = await tracker.poll();
    expect(second.specs).toEqual(first.specs);
    expect(fake.requests("list")).toHaveLength(2);
    expect(fake.requests("tree")).toHaveLength(1);
    expect(fake.requests("comments")).toHaveLength(1);
    expect(repo).toHaveBeenCalledTimes(1);
    const query = fake.requests("tree")[0]?.query ?? "";
    // One level only: a nested sub-issue page multiplies the GraphQL cost.
    expect(query.match(/subIssues\(first:/g)).toHaveLength(1);
    expect(query).toContain("subIssues(first: 50");
    expect(fake.requests("tree")[0]?.variables).toEqual({
      url: "https://github.com/acme/garden/issues/10",
      cursor: null,
    });
    expect(query).toContain("labels(first: 20) { nodes { name color } }");
    expect(query).toContain("assignees(first: 5)");
    expect(query).toContain("blockedBy(first: 10)");
    expect(query).toContain(
      "closedByPullRequestsReferences(first: 5, includeClosedPrs: true)",
    );
    expect(query).toContain("number state headRefName");
  });

  it("shows a spec's labels from the list, although its tree is not fetched again", async () => {
    const { fake, tracker } = setup();
    populate(fake);
    await tracker.poll();
    const spec = fake.open.find((entry) => entry.number === 10);
    if (!spec) throw new Error("The fixture has no spec 10.");
    spec.labels = { nodes: [{ name: "water", color: "0075ca" }] };
    fake.calls = [];
    const result = await tracker.poll();
    expect(fake.calls.map(operation)).not.toContain("tree");
    expect(result.specs.find((entry) => entry.number === 10)?.labels).toEqual([
      { name: "water", color: "0075ca" },
    ]);
  });

  it("lists root leaf issues with PR branches and excludes old closures and sub-issues", async () => {
    const { fake, tracker } = setup();
    populate(fake);
    fake.open.push(
      issue(92, {
        updatedAt: changedAt,
        labels: {
          nodes: [
            { name: "enhancement", color: "a2eeef" },
            { name: "odd", color: "red;}" },
            { name: "plain" },
          ],
        },
        closedByPullRequestsReferences: {
          nodes: [
            { number: 101, state: "OPEN", headRefName: "feat/garden" },
            { number: 102, state: "MERGED", headRefName: "feat/orchard" },
            { number: 103, state: "CLOSED", headRefName: "feat/abandoned" },
            { number: 104, state: "MERGED", headRefName: null },
            { number: 105, state: "OPEN" },
          ],
        },
      }),
    );
    fake.closed = [
      issue(80, {
        state: "CLOSED",
        closedAt: "2026-06-20T12:00:00.000Z",
        updatedAt: changedAt,
      }),
      issue(81, { state: "CLOSED", closedAt: "2026-05-31T12:00:00.000Z" }),
      issue(82, { state: "CLOSED", closedAt: "2026-05-31T11:59:59.999Z" }),
      issue(83, { state: "CLOSED", closedAt: start, parent: parent(10) }),
    ];
    const result = await tracker.poll();
    expect(result.status.state).toBe("ok");
    expect(result.issues.map((entry) => entry.number)).toEqual([
      80, 90, 92, 81, 91,
    ]);
    expect(result.issues.find((entry) => entry.number === 92)).toEqual({
      number: 92,
      title: "Garden task 92",
      url: "https://github.com/acme/garden/issues/92",
      state: "open",
      labels: [
        { name: "enhancement", color: "a2eeef" },
        { name: "odd", color: null },
        { name: "plain", color: null },
      ],
      updated_at: changedAt,
      closed_at: null,
      prs: [
        { number: 101, state: "open", head_ref: "feat/garden" },
        { number: 102, state: "merged", head_ref: "feat/orchard" },
        { number: 103, state: "closed", head_ref: "feat/abandoned" },
        { number: 104, state: "merged", head_ref: null },
        { number: 105, state: "open", head_ref: null },
      ],
    });
    expect(result.issues.find((entry) => entry.number === 80)).toMatchObject({
      state: "closed",
      closed_at: "2026-06-20T12:00:00.000Z",
      updated_at: changedAt,
    });
    expect(result.loose.map((entry) => entry.number)).toEqual([90, 92, 91]);
    expect(result.specs.map((entry) => entry.number)).toEqual([10]);
    const query = fake.requests("list")[0]?.query ?? "";
    expect(
      query.match(
        /closedByPullRequestsReferences\(first: 5, includeClosedPrs: true\)/g,
      ),
    ).toHaveLength(2);
    expect(query.match(/number state headRefName/g)).toHaveLength(2);
  });

  it.each([
    "https://example.com/acme/garden/issues/90",
    "https://github.com.example/acme/garden/issues/90",
    "http://github.com/acme/garden/issues/90",
  ])("rejects an issue URL using the loose issue rule: %s", async (url) => {
    const { fake, tracker } = setup();
    fake.open = [issue(90, { url })];
    const result = await tracker.poll();
    expect(result.issues[0]?.url).toBe("");
    expect(result.loose[0]?.url).toBe("");
  });

  it("keeps root PR branches on specs and preserves sub-issue PRs", async () => {
    const { fake, tracker } = setup();
    const child = issue(11, {
      parent: parent(10),
      closedByPullRequestsReferences: {
        nodes: [
          { number: 21, state: "OPEN", headRefName: "feat/garden-child" },
        ],
      },
    });
    const root = spec(10, [child]);
    root.closedByPullRequestsReferences = {
      nodes: [{ number: 20, state: "MERGED", headRefName: "feat/garden" }],
    };
    fake.open = [root, child];
    fake.trees.set(10, root);
    const result = await tracker.poll();
    expect(result.specs[0]?.prs).toEqual([
      { number: 20, state: "merged", head_ref: "feat/garden" },
    ]);
    expect(result.details.get(10)?.tasks[0]?.ticket?.prs).toEqual([
      { number: 21, state: "open" },
    ]);
    expect(result.issues).toEqual([]);
  });

  it("refetches only the spec containing a changed descendant and only its changed comments", async () => {
    const { fake, tracker } = setup();
    const { root, child } = populate(fake);
    const otherChild = issue(21, { parent: parent(20) });
    const otherRoot = spec(20, [otherChild]);
    fake.open.push(otherRoot, otherChild);
    fake.trees.set(20, otherRoot);
    await tracker.poll();
    const changedChild = { ...child, updatedAt: changedAt };
    fake.open = fake.open.map((entry) =>
      entry.number === 11 ? changedChild : entry,
    );
    fake.trees.set(10, { ...root, subIssues: { nodes: [changedChild] } });
    fake.comments.set(issue(11).url, [
      {
        createdAt: changedAt,
        body: "<!-- sop:review verdict=passed cycle=2 -->\nFictitious private discussion.",
      },
    ]);
    const result = await tracker.poll();
    expect(fake.requests("tree").map(treeNumber)).toEqual([10, 20, 10]);
    expect(fake.requests("comments").map(commentNumbers)).toEqual([
      [11, 21],
      [11],
    ]);
    expect(result.details.get(10)?.tasks[0]).toMatchObject({
      updated_at: changedAt,
      verdict: "passed",
      verdict_at: changedAt,
      ticket: { cycle: 2, markers: [{ agent: null, verdict: "passed" }] },
    });
    expect(JSON.stringify(result.details.get(10))).not.toContain(
      "Fictitious private discussion",
    );
  });

  it("refetches a spec for a new child whose parent is already in the cached tree", async () => {
    const { fake, tracker } = setup();
    const { root, child } = populate(fake);
    await tracker.poll();
    const grandchild = issue(12, { parent: parent(11) });
    fake.open.push(grandchild);
    fake.trees.set(10, {
      ...root,
      subIssues: {
        nodes: [
          {
            ...child,
            subIssuesSummary: { total: 1, completed: 0 },
            subIssues: { nodes: [grandchild] },
          },
        ],
      },
    });
    const result = await tracker.poll();
    // The spec again, then #11, which now has its own sub-issue.
    expect(fake.requests("tree").map(treeNumber)).toEqual([10, 10, 11]);
    expect(fake.requests("comments").map(commentNumbers)).toEqual([[11], [12]]);
    expect(
      result.details.get(10)?.tasks.find((task) => task.id === "#12")?.ticket
        ?.group,
    ).toBe("#11");
  });

  it("refetches a spec whose sub-issue summary changed without a newer updatedAt", async () => {
    const { fake, tracker } = setup();
    populate(fake);
    await tracker.poll();
    fake.open = fake.open.map((entry) =>
      entry.number === 10
        ? {
            ...entry,
            subIssuesSummary: {
              total: entry.subIssuesSummary.total + 1,
              completed: entry.subIssuesSummary.completed,
            },
          }
        : entry,
    );
    await tracker.poll();
    expect(fake.requests("tree")).toHaveLength(2);
  });

  it("takes a cached spec's closing PRs from the listing without refetching its tree", async () => {
    const { fake, tracker } = setup();
    populate(fake);
    await tracker.poll();
    // A PR now closes spec 10; the spec's own updatedAt does not change.
    fake.open = fake.open.map((entry) =>
      entry.number === 10
        ? {
            ...entry,
            closedByPullRequestsReferences: {
              nodes: [
                { number: 30, state: "OPEN", headRefName: "feat/garden" },
              ],
            },
          }
        : entry,
    );
    const result = await tracker.poll();
    expect(fake.requests("tree")).toHaveLength(1);
    expect(result.specs.find((entry) => entry.number === 10)?.prs).toEqual([
      { number: 30, state: "open", head_ref: "feat/garden" },
    ]);
  });

  it("refetches a spec when an open member is no longer listed", async () => {
    const { fake, tracker } = setup();
    populate(fake);
    await tracker.poll();
    // #11 left the spec or closed long ago: it is gone from the open list.
    fake.open = fake.open.filter((entry) => entry.number !== 11);
    await tracker.poll();
    expect(fake.requests("tree")).toHaveLength(2);
  });

  it("refreshes a changed spec root and forces a full tree refresh after ten minutes", async () => {
    const { fake, tracker, advance } = setup();
    const { root } = populate(fake);
    await tracker.poll();
    fake.open = fake.open.map((entry) =>
      entry.number === 10 ? { ...entry, updatedAt: changedAt } : entry,
    );
    fake.trees.set(10, { ...root, updatedAt: changedAt });
    await tracker.poll();
    expect(fake.requests("tree")).toHaveLength(2);
    expect(fake.requests("comments")).toHaveLength(1);
    advance(10 * minuteMs - 1);
    await tracker.poll();
    expect(fake.requests("tree")).toHaveLength(2);
    advance(1);
    await tracker.poll();
    expect(fake.requests("tree")).toHaveLength(3);
    expect(fake.requests("comments")).toHaveLength(1);
  });

  it("fetches one level per tree query, following children with sub-issues", async () => {
    const { fake, tracker } = setup();
    const leaf = issue(14, { parent: parent(13) });
    const grandchild = issue(13, {
      parent: parent(12),
      subIssuesSummary: { total: 1, completed: 0 },
    });
    const child = { ...spec(12, [grandchild]), parent: parent(10) };
    const root = spec(10, [child]);
    // GitHub lists every open issue, sub-issues included.
    fake.open = [root, child, grandchild, leaf];
    fake.trees.set(10, root);
    fake.trees.set(13, { ...grandchild, subIssues: { nodes: [leaf] } });
    const result = await tracker.poll();
    expect(fake.requests("tree").map(treeNumber)).toEqual([10, 12, 13]);
    expect(result.details.get(10)?.tasks.map((task) => task.id)).toEqual([
      "#12",
      "#13",
      "#14",
    ]);
    expect(commentNumbers(fake.requests("comments")[0] as Request)).toEqual([
      12, 13, 14,
    ]);
    await tracker.poll();
    expect(fake.requests("tree")).toHaveLength(3);
  });

  it("follows sub-issue continuation cursors", async () => {
    const { fake, tracker } = setup();
    const root = spec(10, [issue(11)]);
    root.subIssuesSummary.total = 2;
    root.subIssues = {
      nodes: [issue(11)],
      pageInfo: { hasNextPage: true, endCursor: "next-children" },
    };
    fake.open = [root];
    fake.trees.set(10, root);
    fake.treePages.set("10:next-children", spec(10, [issue(12)]));
    const result = await tracker.poll();
    expect(
      fake.requests("tree").map((request) => request.variables.cursor),
    ).toEqual([null, "next-children"]);
    expect(result.details.get(10)?.tasks.map((task) => task.id)).toEqual([
      "#11",
      "#12",
    ]);
  });

  it("keeps a same-numbered sub-issue from another repository apart and its tree cached", async () => {
    const { fake, tracker, advance } = setup();
    const local = issue(11, { parent: parent(10) });
    const foreign = issue(11, {
      url: "https://github.com/acme/orchard/issues/11",
    });
    const root = spec(10, [local, foreign]);
    fake.open = [root, local];
    fake.trees.set(10, root);
    fake.comments.set(foreign.url, [
      { createdAt: start, body: "<!-- sop:review verdict=passed -->" },
    ]);
    const first = await tracker.poll();
    expect(first.status.state).toBe("ok");
    expect(fake.requests("comments")[0]?.variables).toEqual({
      u0: local.url,
      u1: foreign.url,
    });
    const tasks = first.details.get(10)?.tasks ?? [];
    expect(tasks.map((task) => [task.id, task.ticket?.markers.length])).toEqual(
      [
        ["#11", 0],
        ["acme/orchard#11", 1],
      ],
    );
    advance(minuteMs);
    expect((await tracker.poll()).status.state).toBe("ok");
    expect(fake.requests("tree")).toHaveLength(1);
    expect(fake.requests("comments")).toHaveLength(1);
  });

  it("fetches the sub-issues of a group from another repository by its URL", async () => {
    const { fake, tracker } = setup();
    const leaf = issue(31, {
      url: "https://github.com/acme/orchard/issues/31",
    });
    const group = issue(30, {
      url: "https://github.com/acme/orchard/issues/30",
      subIssuesSummary: { total: 1, completed: 0 },
      subIssues: { nodes: [leaf] },
    });
    const root = spec(10, [group]);
    fake.open = [root];
    fake.trees.set(10, root);
    const result = await tracker.poll();
    expect(
      fake.requests("tree").map((request) => request.variables.url),
    ).toEqual([root.url, group.url]);
    expect(result.details.get(10)?.tasks.map((task) => task.id)).toEqual([
      "acme/orchard#30",
      "acme/orchard#31",
    ]);
  });

  it("fails as an API error when a sub-issue cannot be resolved", async () => {
    const { fake, tracker } = setup();
    const { child } = populate(fake);
    fake.missing.add(child.url);
    expect((await tracker.poll()).status).toMatchObject({
      state: "error",
      error: { code: "trackerApi" },
    });
  });

  it("limits comment batches to twenty changed tickets, retaining only parsed markers", async () => {
    const { fake, tracker } = setup();
    const children = Array.from({ length: 41 }, (_, index) =>
      issue(100 + index),
    );
    const root = spec(10, children);
    fake.open = [root];
    fake.trees.set(10, root);
    fake.comments.set(issue(100).url, [
      { createdAt: start, body: "An ordinary fictitious discussion." },
      {
        createdAt: changedAt,
        body: "<!-- sop:review verdict=passed -->\nNotes.",
      },
    ]);
    const result = await tracker.poll();
    expect(
      fake
        .requests("comments")
        .map((request) => commentNumbers(request).length),
    ).toEqual([20, 20, 1]);
    for (const request of fake.requests("comments")) {
      expect(request.query).toContain("comments(last: 30)");
    }
    expect(result.details.get(10)?.tasks[0]?.ticket?.markers).toHaveLength(1);
    expect(JSON.stringify(result.details.get(10))).not.toContain("body");
  });

  it("caps open issue pagination at five pages and includes only recently closed roots", async () => {
    const { fake, tracker } = setup();
    const recentlyClosed = spec(70, [issue(71, { state: "CLOSED" })]);
    recentlyClosed.state = "CLOSED";
    recentlyClosed.closedAt = "2026-06-20T12:00:00.000Z";
    const oldClosed = {
      ...recentlyClosed,
      number: 80,
      closedAt: "2026-05-01T00:00:00.000Z",
    };
    fake.pages = Array.from({ length: 6 }, (_, index) => [issue(100 + index)]);
    fake.closed = [
      recentlyClosed,
      oldClosed,
      issue(72, {
        state: "CLOSED",
        closedAt: start,
        parent: parent(70),
      }),
    ];
    fake.trees.set(70, recentlyClosed);
    const result = await tracker.poll();
    expect(fake.requests("list")).toHaveLength(5);
    expect(fake.requests("list")[0]?.query).toContain(
      "states: OPEN, first: 100",
    );
    expect(fake.requests("list")[0]?.query).toContain(
      "states: CLOSED, first: 50",
    );
    expect(fake.requests("list")[0]?.query).toContain("direction: DESC");
    expect(result.loose.map((entry) => entry.number)).toEqual([
      100, 101, 102, 103, 104,
    ]);
    expect(result.issues.map((entry) => entry.number)).toEqual([
      100, 101, 102, 103, 104,
    ]);
    for (const request of fake.requests("list")) {
      expect(request.query).toContain("headRefName");
    }
    expect(result.specs).toMatchObject([
      { number: 70, state: "closed", status: "done" },
    ]);
    expect(fake.requests("tree")).toHaveLength(1);
  });

  const failures = [
    ["missing", "gh-missing", null],
    ["auth", "gh-unauthenticated", null],
    ["rate-limited", "error", "trackerRateLimited"],
    ["network", "error", "trackerNetwork"],
    ["api", "error", "trackerApi"],
  ] as const;
  it.each(failures)(
    "maps %s failures, keeps the last good data and backs off",
    async (kind, state, code) => {
      const { fake, tracker, advance } = setup();
      populate(fake);
      const good = await tracker.poll();
      fake.error = new GhError(kind, "Fictitious private error output.");
      const failed = await tracker.poll();
      expect(failed.status).toEqual({
        state,
        repo: "acme/garden",
        synced_at: start,
        error: code ? { code, vars: {} } : null,
      });
      expect(failed.specs).toBe(good.specs);
      expect(failed.loose).toBe(good.loose);
      expect(failed.issues).toBe(good.issues);
      expect(failed.details).toBe(good.details);
      expect(JSON.stringify(failed.status)).not.toContain("private");
      const calls = fake.calls.length;
      // A missing or logged-out gh waits for the user: checked every 5 minutes.
      const wait = kind === "missing" || kind === "auth" ? 300_000 : 30_000;
      advance(wait - 1);
      expect(await tracker.poll()).toBe(failed);
      expect(fake.calls).toHaveLength(calls);
      advance(1);
      await tracker.poll();
      expect(fake.calls).toHaveLength(calls + 1);
    },
  );

  it.each(failures)(
    "handles %s before any success with an empty snapshot",
    async (kind, state) => {
      const { fake, tracker } = setup();
      fake.error = new GhError(kind, "Fictitious failure.");
      expect(await tracker.poll()).toMatchObject({
        status: { state, synced_at: null },
        specs: [],
        loose: [],
        issues: [],
        details: new Map(),
      });
    },
  );

  it("doubles backoff up to five minutes and resets it after success", async () => {
    const { fake, tracker, advance } = setup();
    fake.error = new GhError("network", "Fictitious failure.");
    await tracker.poll();
    for (const delay of [30_000, 60_000, 120_000, 240_000, 300_000, 300_000]) {
      const calls = fake.calls.length;
      advance(delay - 1);
      await tracker.poll();
      expect(fake.calls).toHaveLength(calls);
      advance(1);
      await tracker.poll();
      expect(fake.calls).toHaveLength(calls + 1);
    }
    fake.error = undefined;
    advance(300_000);
    expect((await tracker.poll()).status.state).toBe("ok");
    fake.error = new GhError("api", "Fictitious failure.");
    await tracker.poll();
    const calls = fake.calls.length;
    advance(30_000);
    await tracker.poll();
    expect(fake.calls).toHaveLength(calls + 1);
  });

  it.each([
    "not JSON",
    JSON.stringify({
      errors: [{ message: "Fictitious private error." }],
      data: {},
    }),
    JSON.stringify({ data: null }),
  ])(
    "handles invalid GraphQL results without throwing or exposing output",
    async (output) => {
      const { fake, tracker } = setup();
      fake.invalid = output;
      const result = await tracker.poll();
      expect(result.status).toMatchObject({
        state: "error",
        error: { code: "trackerApi", vars: {} },
      });
      expect(JSON.stringify(result.status)).not.toContain("private");
    },
  );

  it("does not commit partially refreshed trees or marker timestamps after a comment failure", async () => {
    const { fake, tracker, advance } = setup();
    const { root, child } = populate(fake);
    const good = await tracker.poll();
    const changedChild = { ...child, updatedAt: changedAt };
    fake.open = fake.open.map((entry) =>
      entry.number === 11 ? changedChild : entry,
    );
    fake.trees.set(10, { ...root, subIssues: { nodes: [changedChild] } });
    fake.failComments = true;
    const failed = await tracker.poll();
    expect(failed.details).toBe(good.details);
    fake.failComments = false;
    advance(30_000);
    const recovered = await tracker.poll();
    expect(recovered.status.state).toBe("ok");
    expect(fake.requests("tree")).toHaveLength(3);
    expect(fake.requests("comments").map(commentNumbers)).toEqual([
      [11],
      [11],
      [11],
    ]);
    expect(recovered.details.get(10)?.tasks[0]?.updated_at).toBe(changedAt);
  });

  it("shares one in-flight poll and removes roots that leave the listing", async () => {
    const { fake, tracker } = setup();
    populate(fake);
    const [first, second] = await Promise.all([tracker.poll(), tracker.poll()]);
    expect(first).toBe(second);
    expect(fake.requests("list")).toHaveLength(1);
    fake.open = [];
    const removed = await tracker.poll();
    expect(removed.specs).toEqual([]);
    expect(removed.details.size).toBe(0);
    expect(removed.loose).toEqual([]);
    expect(removed.issues).toEqual([]);
  });
});

describe("read-only command runners with fake executables", () => {
  let root: string;
  let bin: string;
  const fixture = fileURLToPath(
    new URL("./fixtures/fake-board-gh.cjs", import.meta.url),
  );

  beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), "fenrir-board-gh-")));
    bin = join(root, "bin with spaces");
    await mkdir(bin);
    for (const name of ["gh", "git"]) {
      const command = join(bin, scriptName(name));
      await copyFile(fixture, command);
      await chmod(command, 0o755);
    }
    const env = withPath(bin);
    vi.stubEnv("PATH", env.PATH);
    if (env.PATHEXT) vi.stubEnv("PATHEXT", env.PATHEXT);
    vi.stubEnv("FENRIR_BOARD_GH_MODE", "");
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  });

  it("passes arguments literally and writes JSON to stdin with prompting disabled", async () => {
    const input = JSON.stringify({
      query: "query { viewer { login } }",
      variables: {},
    });
    const args = ["api", "graphql", "--input", "-"];
    const output = await runGh(root)(args, input);
    expect(JSON.parse(output)).toEqual({ args, input, cwd: root, prompt: "1" });
    expect(JSON.parse(await runGh(root)(["literal; argument"]))).toMatchObject({
      args: ["literal; argument"],
      input: "",
    });
  });

  it("classifies a missing gh executable", async () => {
    vi.stubEnv("PATH", join(root, "missing executables"));
    await expect(runGh(root)(["api", "graphql"])).rejects.toMatchObject({
      name: "GhError",
      kind: "missing",
      message: expect.stringContaining("Install"),
    });
  });

  it.each([
    ["auth-code", "auth"],
    ["auth-text", "auth"],
    ["rate", "rate-limited"],
    ["network", "network"],
    ["api", "api"],
    ["unresolved", "api"],
  ])("classifies %s and suppresses all raw output", async (mode, kind) => {
    vi.stubEnv("FENRIR_BOARD_GH_MODE", mode);
    const error = await runGh(root)(["api", "graphql"]).catch(
      (failure: unknown) => failure,
    );
    expect(error).toBeInstanceOf(GhError);
    expect(error).toMatchObject({ kind });
    expect(String(error)).not.toContain("Fictitious private output");
    expect(String(error)).not.toContain("HTTP");
  });

  it("prefers origin, otherwise requires exactly one GitHub remote", async () => {
    vi.stubEnv(
      "FENRIR_BOARD_REMOTES",
      [
        "backup\thttps://github.com/acme/orchard.git (fetch)",
        "origin\tgit@github.com:acme/garden.git (fetch)",
        "origin\tgit@github.com:acme/garden.git (push)",
      ].join("\n"),
    );
    expect(await detectRepo(root)).toBe("acme/garden");
    vi.stubEnv(
      "FENRIR_BOARD_REMOTES",
      [
        "origin\thttps://example.com/acme/garden.git (fetch)",
        "upstream\tssh://git@github.com/acme/garden.git (fetch)",
        "upstream\tssh://git@github.com/acme/garden.git (push)",
      ].join("\n"),
    );
    expect(await detectRepo(root)).toBe("acme/garden");
    vi.stubEnv(
      "FENRIR_BOARD_REMOTES",
      [
        "one\thttps://github.com/acme/garden.git (fetch)",
        "two\thttps://github.com/acme/orchard.git (fetch)",
      ].join("\n"),
    );
    expect(await detectRepo(root)).toBeNull();
    vi.stubEnv("FENRIR_BOARD_REMOTES", "");
    expect(await detectRepo(root)).toBeNull();
  });
});
