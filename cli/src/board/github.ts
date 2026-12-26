import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { resolveCommand } from "../run/command.js";
import {
  buildSpecDetail,
  issueLabels,
  parseMarker,
  prRefs,
  type RawIssue,
  sortSpecs,
  toLooseIssue,
} from "./tickets.js";
import type {
  IssueRef,
  LooseIssue,
  SpecDetail,
  SpecSummary,
  TicketMarker,
  TrackerStatus,
} from "./types.js";

const execute = promisify(execFile);
const timeoutMs = 15_000;
const maxBuffer = 4 * 1024 * 1024;
const refreshMs = 10 * 60 * 1000;
const recentMs = 30 * 24 * 60 * 60 * 1000;
const initialBackoffMs = 30_000;
const maxBackoffMs = 5 * 60 * 1000;

export class GhError extends Error {
  constructor(
    readonly kind: "missing" | "auth" | "rate-limited" | "network" | "api",
    message: string,
  ) {
    super(message);
    this.name = "GhError";
  }
}

export type GhRunner = (
  args: readonly string[],
  input?: string,
) => Promise<string>;

function classify(error: unknown): GhError {
  const detail = error as NodeJS.ErrnoException & {
    stderr?: string;
    killed?: boolean;
  };
  const stderr = typeof detail?.stderr === "string" ? detail.stderr : "";
  const code = detail?.code;
  if (code === "ENOENT") {
    return new GhError("missing", "Install GitHub CLI (gh) and retry.");
  }
  if (String(code) === "4" || /gh auth login|authenticat/i.test(stderr)) {
    return new GhError("auth", "Run gh auth login and retry.");
  }
  if (/rate[ -]?limit/i.test(stderr)) {
    return new GhError(
      "rate-limited",
      "GitHub rate limit reached. Retry later.",
    );
  }
  if (
    (detail?.killed && code !== "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") ||
    /^(?:ETIMEDOUT|ECONN\w*|ENET\w*|EHOST\w*|EAI_AGAIN|ENOTFOUND)$/.test(
      String(code),
    ) ||
    /timed? out|timeout|connect|could not resolve host|network|no such host|TLS|dial tcp|unexpected EOF/i.test(
      stderr,
    )
  ) {
    return new GhError("network", "Cannot reach GitHub. Check the connection.");
  }
  return new GhError("api", "GitHub request failed. Retry or check gh access.");
}

/** Run without a shell or a prompt; never expose tool output in errors. */
export function runGh(root: string): GhRunner {
  return async (args, input) => {
    try {
      const env = { ...process.env, GH_PROMPT_DISABLED: "1" };
      const [file = "gh", ...rest] = await resolveCommand(["gh", ...args], {
        env,
      });
      const execution = execute(file, rest, {
        cwd: root,
        env,
        shell: false,
        windowsHide: true,
        timeout: timeoutMs,
        maxBuffer,
        encoding: "utf8",
      });
      execution.child.stdin?.on("error", () => {});
      execution.child.stdin?.end(input);
      return (await execution).stdout;
    } catch (error) {
      throw classify(error);
    }
  };
}

export function parseGitHubRemote(url: string): string | null {
  let path: string;
  const scp = /^git@github\.com:([^\s]+)$/i.exec(url);
  if (scp?.[1]) {
    path = scp[1];
  } else {
    try {
      const parsed = new URL(url);
      if (
        parsed.hostname.toLowerCase() !== "github.com" ||
        !["https:", "ssh:"].includes(parsed.protocol) ||
        parsed.search ||
        parsed.hash ||
        parsed.password ||
        (parsed.protocol === "https:" && parsed.username)
      ) {
        return null;
      }
      path = parsed.pathname.replace(/^\//, "");
    } catch {
      return null;
    }
  }
  const repo = path.replace(/\/$/, "").replace(/\.git$/, "");
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) return null;
  if (repo.split("/").some((part) => part === "." || part === "..")) {
    return null;
  }
  return repo;
}

export async function detectRepo(root: string): Promise<string | null> {
  try {
    const [file = "git", ...args] = await resolveCommand([
      "git",
      "remote",
      "-v",
    ]);
    const execution = execute(file, args, {
      cwd: root,
      shell: false,
      windowsHide: true,
      timeout: timeoutMs,
      maxBuffer,
      encoding: "utf8",
    });
    execution.child.stdin?.end();
    const remotes = new Map<string, string>();
    for (const line of (await execution).stdout.split(/\r?\n/)) {
      const match = /^(\S+)\s+(\S+)\s+\((fetch|push)\)$/.exec(line);
      const [, name, url, direction] = match ?? [];
      if (!name || !url || direction !== "fetch") continue;
      const repo = parseGitHubRemote(url);
      if (repo) remotes.set(name, repo);
    }
    return (
      remotes.get("origin") ??
      (remotes.size === 1 ? ([...remotes.values()][0] ?? null) : null)
    );
  } catch {
    return null;
  }
}

interface Connection<T> {
  nodes: T[];
  pageInfo?: { hasNextPage: boolean; endCursor: string | null };
}

interface GraphIssue {
  number: number;
  title: string;
  state: RawIssue["state"];
  stateReason: RawIssue["stateReason"];
  url: string;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  labels: Connection<{ name: string; color?: string }>;
  parent?: { url: string } | null;
  subIssuesSummary: RawIssue["subIssuesSummary"];
  assignees?: Connection<{ login: string }>;
  blockedBy?: Connection<RawIssue["blockedBy"][number]>;
  closedByPullRequestsReferences?: Connection<RawIssue["prs"][number]>;
  subIssues?: Connection<GraphIssue>;
}

const issueFields = `
  number title state stateReason url createdAt updatedAt closedAt
  labels(first: 20) { nodes { name color } }
  subIssuesSummary { total completed }
  closedByPullRequestsReferences(first: 5, includeClosedPrs: true) {
    nodes { number state headRefName }
  }
`;
const ticketFields = `${issueFields}
  assignees(first: 5) { nodes { login } }
  blockedBy(first: 10) { nodes { number state url } }
`;
const pageInfo = "pageInfo { hasNextPage endCursor }";

// One level per request. GraphQL cost follows the page sizes requested, not
// the issues returned: a nested grandchild page multiplies it about thirtyfold,
// so children with sub-issues get their own request. By URL, because a
// sub-issue may live in another repository.
const treeQuery = `query BoardTree($url: URI!, $cursor: String) {
  resource(url: $url) {
    ... on Issue {
      ${ticketFields}
      subIssues(first: 50, after: $cursor) {
        ${pageInfo}
        nodes { ${ticketFields} }
      }
    }
  }
}`;

function listQuery(includeClosed: boolean): string {
  const closedIssues = includeClosed
    ? `closedIssues: issues(states: CLOSED, first: 50, orderBy: {field: UPDATED_AT, direction: DESC}) {
        nodes { ${issueFields} parent { url } }
      }`
    : "";
  return `query BoardIssues($owner: String!, $name: String!, $cursor: String) {
    repository(owner: $owner, name: $name) {
      openIssues: issues(states: OPEN, first: 100, after: $cursor) {
        ${pageInfo}
        nodes { ${issueFields} parent { url } }
      }
      ${closedIssues}
    }
  }`;
}

function rawIssue(issue: GraphIssue, subIssues: RawIssue[] = []): RawIssue {
  return {
    number: issue.number,
    title: issue.title,
    state: issue.state,
    stateReason: issue.stateReason,
    url: issue.url,
    createdAt: issue.createdAt,
    updatedAt: issue.updatedAt,
    closedAt: issue.closedAt,
    labels: issue.labels.nodes.map((label) => label.name),
    labelColors: new Map(
      issue.labels.nodes.map((label) => [label.name, label.color ?? ""]),
    ),
    assignees: issue.assignees?.nodes.map((assignee) => assignee.login) ?? [],
    blockedBy: issue.blockedBy?.nodes ?? [],
    prs: issue.closedByPullRequestsReferences?.nodes ?? [],
    subIssuesSummary: { ...issue.subIssuesSummary },
    subIssues,
  };
}

function flatten(issue: RawIssue): RawIssue[] {
  return [issue, ...issue.subIssues.flatMap(flatten)];
}

function toIssueRef(issue: RawIssue): IssueRef {
  return {
    ...toLooseIssue(issue),
    labels: issueLabels(issue),
    state: issue.state === "OPEN" ? "open" : "closed",
    closed_at: issue.closedAt,
    prs: prRefs(issue),
  };
}

interface CachedTree {
  root: RawIssue;
  fetchedAt: number;
}

interface CachedMarkers {
  updatedAt: string;
  markers: TicketMarker[];
}

export interface TrackerSnapshot {
  status: TrackerStatus;
  specs: SpecSummary[];
  loose: LooseIssue[];
  /** Root issues without sub-issues, open or closed in the last 30 days, for tracking. */
  issues: IssueRef[];
  details: ReadonlyMap<number, SpecDetail>;
}

export class GitHubTracker {
  private readonly gh: GhRunner;
  private readonly repoSource: () => Promise<string | null>;
  private readonly now: () => Date;
  private repository: Promise<string | null> | undefined;
  private trees = new Map<number, CachedTree>();
  private markers = new Map<string, CachedMarkers>();
  private retryAt = 0;
  private backoff = initialBackoffMs;
  private pending: Promise<TrackerSnapshot> | undefined;
  private snapshot: TrackerSnapshot = {
    status: { state: "loading", repo: null, synced_at: null, error: null },
    specs: [],
    loose: [],
    issues: [],
    details: new Map(),
  };

  constructor(
    root: string,
    options: {
      gh?: GhRunner;
      repo?: () => Promise<string | null>;
      now?: () => Date;
    } = {},
  ) {
    this.gh = options.gh ?? runGh(root);
    this.repoSource = options.repo ?? (() => detectRepo(root));
    this.now = options.now ?? (() => new Date());
  }

  poll(): Promise<TrackerSnapshot> {
    if (this.pending) return this.pending;
    const pending = this.update();
    this.pending = pending;
    void pending.finally(() => {
      this.pending = undefined;
    });
    return pending;
  }

  private async request<T>(
    query: string,
    variables: Record<string, string | number | null>,
  ): Promise<T> {
    const output = await this.gh(
      ["api", "graphql", "--input", "-"],
      JSON.stringify({ query, variables }),
    );
    try {
      const response = JSON.parse(output) as { data?: T; errors?: unknown[] };
      if (response.errors || !response.data) throw new Error();
      return response.data;
    } catch {
      throw new GhError(
        "api",
        "GitHub returned an invalid response. Retry later.",
      );
    }
  }

  private async list(
    variables: Record<string, string>,
    now: number,
  ): Promise<GraphIssue[]> {
    const issues = new Map<number, GraphIssue>();
    let cursor: string | null = null;
    for (let page = 0; page < 5; page++) {
      const data: {
        repository: {
          openIssues: Connection<GraphIssue>;
          closedIssues?: Connection<GraphIssue>;
        };
      } = await this.request(listQuery(page === 0), { ...variables, cursor });
      for (const issue of data.repository.openIssues.nodes) {
        issues.set(issue.number, issue);
      }
      for (const issue of data.repository.closedIssues?.nodes ?? []) {
        if (issue.closedAt && Date.parse(issue.closedAt) >= now - recentMs) {
          issues.set(issue.number, issue);
        }
      }
      const next = data.repository.openIssues.pageInfo;
      if (!next?.hasNextPage || !next.endCursor) break;
      cursor = next.endCursor;
    }
    return [...issues.values()];
  }

  private async tree(
    url: string,
    cursor: string | null = null,
  ): Promise<GraphIssue> {
    const data = await this.request<{ resource: GraphIssue | null }>(
      treeQuery,
      { url, cursor },
    );
    if (!data.resource?.subIssues) {
      throw new GhError("api", "GitHub issue is unavailable. Check gh access.");
    }
    return data.resource;
  }

  private async hydrate(issue: GraphIssue): Promise<RawIssue> {
    if (!issue.subIssues && issue.subIssuesSummary.total > 0) {
      return this.hydrate(await this.tree(issue.url));
    }
    const children = [...(issue.subIssues?.nodes ?? [])];
    let next = issue.subIssues?.pageInfo;
    while (next?.hasNextPage && next.endCursor) {
      const page = await this.tree(issue.url, next.endCursor);
      children.push(...(page.subIssues?.nodes ?? []));
      next = page.subIssues?.pageInfo;
    }
    const hydrated: RawIssue[] = [];
    for (const child of children) {
      hydrated.push(await this.hydrate(child));
    }
    return rawIssue(issue, hydrated);
  }

  private needsTree(
    spec: GraphIssue,
    cached: CachedTree | undefined,
    listed: GraphIssue[],
    now: number,
  ): boolean {
    if (!cached || now - cached.fetchedAt >= refreshMs) return true;
    if (spec.updatedAt !== cached.root.updatedAt) return true;
    // Moving a sub-issue in or out does not always touch updatedAt; the
    // root's sub-issue summary does change.
    const summary = spec.subIssuesSummary;
    const before = cached.root.subIssuesSummary;
    if (
      summary &&
      (summary.total !== before.total || summary.completed !== before.completed)
    ) {
      return true;
    }
    // Keyed by URL: sub-issues may live in other repositories.
    const members = new Map(
      flatten(cached.root).map((issue) => [issue.url, issue]),
    );
    const seen = new Set(listed.map((issue) => issue.url));
    const local = new URL(cached.root.url).pathname.replace(/\d+$/, "");
    // Every open issue of this repository is listed: an open member missing
    // from the list left the tree or closed. Other repositories are not listed.
    for (const member of members.values()) {
      if (
        member !== cached.root &&
        member.state === "OPEN" &&
        new URL(member.url).pathname.replace(/\d+$/, "") === local &&
        !seen.has(member.url)
      ) {
        return true;
      }
    }
    return listed.some((issue) => {
      const member = members.get(issue.url);
      return member
        ? member.updatedAt !== issue.updatedAt
        : !!issue.parent && members.has(issue.parent.url);
    });
  }

  private async comments(
    tickets: RawIssue[],
    cache: Map<string, CachedMarkers>,
  ): Promise<void> {
    const changed = tickets.filter(
      (issue) => cache.get(issue.url)?.updatedAt !== issue.updatedAt,
    );
    for (let offset = 0; offset < changed.length; offset += 20) {
      const batch = changed.slice(offset, offset + 20);
      // By URL, not number: a sub-issue may live in another repository.
      const declarations = batch
        .map((_, index) => `$u${index}: URI!`)
        .join(", ");
      const aliases = batch
        .map(
          (_, index) => `i${index}: resource(url: $u${index}) {
        ... on Issue { comments(last: 30) { nodes { createdAt body } } }
      }`,
        )
        .join("\n");
      const urls = Object.fromEntries(
        batch.map((issue, index) => [`u${index}`, issue.url]),
      );
      const data = await this.request<
        Record<
          string,
          { comments?: Connection<{ createdAt: string; body: string }> } | null
        >
      >(`query BoardComments(${declarations}) { ${aliases} }`, urls);
      for (const [index, issue] of batch.entries()) {
        const entry = data[`i${index}`];
        if (!entry?.comments) {
          throw new GhError(
            "api",
            "GitHub comments are unavailable. Retry later.",
          );
        }
        const markers = entry.comments.nodes.flatMap((comment) => {
          const marker = parseMarker(comment.body, comment.createdAt);
          return marker ? [marker] : [];
        });
        cache.set(issue.url, { updatedAt: issue.updatedAt, markers });
      }
    }
  }

  private async update(): Promise<TrackerSnapshot> {
    try {
      const now = this.now();
      if (now.getTime() < this.retryAt) return this.snapshot;
      this.repository ??= Promise.resolve().then(this.repoSource);
      const repo = await this.repository;
      if (!repo) {
        this.snapshot = {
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
        };
        return this.snapshot;
      }
      this.snapshot = {
        ...this.snapshot,
        status: { ...this.snapshot.status, repo },
      };
      const [owner = "", name = ""] = repo.split("/");
      const variables = { owner, name };
      const listed = await this.list(variables, now.getTime());
      const roots = listed.filter((issue) => !issue.parent);
      const specs = roots.filter((issue) => issue.subIssuesSummary.total > 0);
      const trees = new Map<number, CachedTree>();
      for (const spec of specs) {
        const cached = this.trees.get(spec.number);
        if (cached && !this.needsTree(spec, cached, listed, now.getTime())) {
          // The list already carries the root's current closing PRs and
          // labels; a changed PR or a recolored label need not touch the
          // spec's updatedAt.
          const { prs, labels, labelColors } = rawIssue(spec);
          trees.set(spec.number, {
            ...cached,
            root: {
              ...cached.root,
              prs,
              labels,
              ...(labelColors ? { labelColors } : {}),
            },
          });
        } else {
          const root = await this.hydrate(await this.tree(spec.url));
          trees.set(spec.number, { root, fetchedAt: now.getTime() });
        }
      }
      const tickets = new Map<string, RawIssue>();
      for (const { root } of trees.values()) {
        for (const ticket of flatten(root).slice(1)) {
          tickets.set(ticket.url, ticket);
        }
      }
      const markers = new Map(
        [...this.markers].filter(([url]) => tickets.has(url)),
      );
      await this.comments([...tickets.values()], markers);
      const histories = new Map(
        [...markers].map(([url, entry]) => [url, entry.markers]),
      );
      const details = new Map(
        [...trees].map(([number, { root }]) => [
          number,
          buildSpecDetail(root, histories),
        ]),
      );
      const snapshot: TrackerSnapshot = {
        status: {
          state: "ok",
          repo,
          synced_at: now.toISOString(),
          error: null,
        },
        specs: sortSpecs([...details.values()].map((detail) => detail.spec)),
        loose: roots
          .filter(
            (issue) =>
              issue.state === "OPEN" && issue.subIssuesSummary.total === 0,
          )
          .map((issue) => toLooseIssue(rawIssue(issue)))
          .sort(
            (a, b) =>
              b.updated_at.localeCompare(a.updated_at) || a.number - b.number,
          ),
        issues: roots
          .filter((issue) => issue.subIssuesSummary.total === 0)
          .map((issue) => toIssueRef(rawIssue(issue)))
          .sort(
            (a, b) =>
              b.updated_at.localeCompare(a.updated_at) || a.number - b.number,
          ),
        details,
      };
      // Commit all caches together, so a partial failure cannot poison the next poll.
      this.trees = trees;
      this.markers = markers;
      this.snapshot = snapshot;
      this.retryAt = 0;
      this.backoff = initialBackoffMs;
    } catch (error) {
      const failure = error instanceof GhError ? error : classify(error);
      const state =
        failure.kind === "missing"
          ? "gh-missing"
          : failure.kind === "auth"
            ? "gh-unauthenticated"
            : "error";
      this.snapshot = {
        ...this.snapshot,
        status: {
          ...this.snapshot.status,
          state,
          error:
            state === "error"
              ? {
                  code:
                    failure.kind === "rate-limited"
                      ? "trackerRateLimited"
                      : failure.kind === "network"
                        ? "trackerNetwork"
                        : "trackerApi",
                  vars: {},
                }
              : null,
        },
      };
      // A missing or logged-out gh is fixed by the user, not by time: check
      // again only every maxBackoffMs, so installing or logging in still shows
      // specs without restarting the board.
      const wait =
        state === "error" ? this.backoff : Math.max(this.backoff, maxBackoffMs);
      this.retryAt = this.now().getTime() + wait;
      this.backoff = Math.min(this.backoff * 2, maxBackoffMs);
    }
    return this.snapshot;
  }
}
