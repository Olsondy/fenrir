import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as github from "../src/board/github.js";
import {
  type TicketCreateOptions,
  ticketCreate,
} from "../src/commands/ticket.js";
import { appendEvent, readEvents } from "../src/events/log.js";
import * as store from "../src/run/store.js";
import { scriptName, withPath } from "./helpers/platform.js";

const run = "garden-split";
const marker = `<!-- fenrir:${run}/plant -->`;
const issue = (number: number) => ({
  id: number + 1000,
  number,
  html_url: `https://github.com/example/garden/issues/${number}`,
});

interface Call {
  method: string;
  path: string;
  input: Record<string, unknown> | undefined;
}

class FakeGitHub {
  calls: Call[] = [];
  issues = new Map<
    number,
    ReturnType<typeof issue> & { body: string | null; pull_request?: object }
  >();
  children = new Set<number>();
  blockers = new Set<number>();
  fail: ((call: Call) => boolean) | undefined;
  respond: ((call: Call) => string | undefined) | undefined;
  beforeLink: (() => Promise<void>) | undefined;

  gh: github.GhRunner = async (args, input) => {
    expect(args.slice(0, 2)).toEqual(["api", "--method"]);
    expect(args.slice(4)).toEqual(input === undefined ? [] : ["--input", "-"]);
    const call: Call = {
      method: args[2] ?? "",
      path: args[3] ?? "",
      input: input === undefined ? undefined : JSON.parse(input),
    };
    this.calls.push(call);
    expect(call.path).toMatch(/^repos\/example\/garden\/issues/);
    if (this.fail?.(call))
      throw new github.GhError(
        "api",
        "GitHub request failed. Retry or check gh access.",
      );
    const response = this.respond?.(call);
    if (response !== undefined) return response;
    const path = call.path.replace(/\?.*$/, "");
    if (path.endsWith("/sub_issues")) {
      await this.beforeLink?.();
      if (call.method === "POST") {
        this.children.add(Number(call.input?.sub_issue_id) - 1000);
        return JSON.stringify(issue(Number(call.input?.sub_issue_id) - 1000));
      }
      return JSON.stringify([...this.children].map(issue));
    }
    if (path.endsWith("/dependencies/blocked_by")) {
      if (call.method === "POST") {
        this.blockers.add(Number(call.input?.issue_id) - 1000);
        return JSON.stringify(issue(Number(call.input?.issue_id) - 1000));
      }
      return JSON.stringify([...this.blockers].map(issue));
    }
    if (path.endsWith("/issues")) {
      if (call.method === "POST") {
        const created = { ...issue(20), body: String(call.input?.body) };
        this.issues.set(20, created);
        return JSON.stringify(created);
      }
      expect(call.path).toBe(
        "repos/example/garden/issues?state=all&sort=created&direction=desc&per_page=100",
      );
      return JSON.stringify([...this.issues.values()]);
    }
    expect(call.method).toBe("GET");
    return JSON.stringify(issue(Number(path.split("/").at(-1))));
  };

  posts() {
    return this.calls.filter((call) => call.method === "POST");
  }
}

describe("ticket create", () => {
  let root: string;
  let fake: FakeGitHub;
  let options: TicketCreateOptions;
  let warn: ReturnType<typeof vi.fn<(message: string) => void>>;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "fenrir-ticket-"));
    fake = new FakeGitHub();
    warn = vi.fn();
    options = {
      run,
      task: "plant",
      title: "Plant the garden",
      bodyFile: "body.md",
    };
    vi.spyOn(store, "projectPaths").mockResolvedValue({
      root,
      commonDir: join(root, ".git"),
    });
    vi.spyOn(github, "detectRepo").mockResolvedValue("example/garden");
    await writeFile(join(root, "body.md"), "Plant flowers.\n");
    await appendEvent(root, run, {
      type: "phase.marked",
      source: "host",
      phase: "build",
      issues: [10],
    });
    await addTask("plant", "feat/plant");
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  });

  async function addTask(task: string, branch?: string, after: string[] = []) {
    await appendEvent(root, run, {
      type: "task.added",
      source: "host",
      task,
      title: task,
      owner: "host",
      after,
      ...(branch ? { branch } : {}),
    });
  }
  async function record(task = "plant", number = 20) {
    await appendEvent(root, run, {
      type: "task.issue",
      source: "cli",
      task,
      issue: number,
      url: issue(number).html_url,
    });
  }
  async function create() {
    return ticketCreate(options, root, { gh: fake.gh, warn });
  }
  async function recorded() {
    return (await readEvents(root, run)).filter(
      (event) => event.type === "task.issue",
    );
  }

  it("creates once, records before linking, and prints the same line on repeat", async () => {
    fake.beforeLink = async () => {
      expect(await recorded()).toHaveLength(1);
    };
    expect(await create()).toBe(
      "#20 https://github.com/example/garden/issues/20",
    );
    expect(await create()).toBe(
      "#20 https://github.com/example/garden/issues/20",
    );
    expect(fake.posts()).toEqual([
      {
        method: "POST",
        path: "repos/example/garden/issues",
        input: { title: options.title, body: `Plant flowers.\n\n${marker}` },
      },
      {
        method: "POST",
        path: "repos/example/garden/issues/10/sub_issues",
        input: { sub_issue_id: 1020 },
      },
    ]);
    expect(await recorded()).toEqual([
      expect.objectContaining({
        source: "cli",
        task: "plant",
        issue: 20,
        url: issue(20).html_url,
      }),
    ]);
    expect(fake.children).toEqual(new Set([20]));
    expect(warn).not.toHaveBeenCalled();
  });

  it("recovers an unrecorded marker, including closed issues and excluding pull requests", async () => {
    fake.issues.set(19, { ...issue(19), body: marker, pull_request: {} });
    fake.issues.set(21, { ...issue(21), body: `Closed work\n${marker}` });
    expect(await create()).toBe(
      "#21 https://github.com/example/garden/issues/21",
    );
    expect(fake.posts()).toEqual([
      {
        method: "POST",
        path: "repos/example/garden/issues/10/sub_issues",
        input: { sub_issue_id: 1021 },
      },
    ]);
    expect(await recorded()).toHaveLength(1);
  });

  it("ignores empty bodies and other run or task markers", async () => {
    fake.issues.set(17, { ...issue(17), body: null });
    fake.issues.set(18, {
      ...issue(18),
      body: `<!-- fenrir:another-run/plant -->`,
    });
    fake.issues.set(19, {
      ...issue(19),
      body: `<!-- fenrir:${run}/another-task -->`,
    });
    await create();
    expect(
      fake.posts().filter((call) => call.path.endsWith("/issues")),
    ).toHaveLength(1);
  });

  it("recovers after recording failed, without creating another issue", async () => {
    vi.spyOn(store, "withRunLock").mockRejectedValueOnce(
      new Error("Run state is locked. Retry."),
    );
    await expect(create()).rejects.toThrow("Run state is locked");
    expect(await recorded()).toHaveLength(0);
    await create();
    expect(
      fake.posts().filter((call) => call.path.endsWith("/issues")),
    ).toHaveLength(1);
    expect(await recorded()).toHaveLength(1);
    expect(fake.children.has(20)).toBe(true);
  });

  it("recovers from a recorded issue and looks up its database id only if needed", async () => {
    await record();
    await create();
    expect(fake.calls.map((call) => call.path)).toEqual([
      "repos/example/garden/issues/10/sub_issues?per_page=100",
      "repos/example/garden/issues/20",
      "repos/example/garden/issues/10/sub_issues",
    ]);
    expect(await recorded()).toHaveLength(1);
  });

  it.each(["GET", "POST"])(
    "keeps the event after a %s link failure, then links on repeat",
    async (method) => {
      fake.fail = (call) =>
        call.method === method && call.path.includes("/sub_issues");
      await expect(create()).rejects.toThrow(
        /Issue #20 .*Repeating the same command links it/,
      );
      expect(await recorded()).toHaveLength(1);
      fake.fail = undefined;
      await create();
      expect(fake.children.has(20)).toBe(true);
      expect(
        fake.posts().filter((call) => call.path.endsWith("/issues")),
      ).toHaveLength(1);
    },
  );

  it("can repeat safely after a creation that reached GitHub but timed out", async () => {
    fake.respond = (call) => {
      if (call.method !== "POST" || !call.path.endsWith("/issues")) return;
      fake.issues.set(20, { ...issue(20), body: marker });
      throw new github.GhError(
        "network",
        "Cannot reach GitHub. Check the connection.",
      );
    };
    await expect(create()).rejects.toThrow(
      /Cannot reach GitHub.*Repeating the same command is safe/,
    );
    expect(await recorded()).toHaveLength(0);
    fake.respond = undefined;
    await create();
    expect(
      fake.posts().filter((call) => call.path.endsWith("/issues")),
    ).toHaveLength(1);
    expect(await recorded()).toHaveLength(1);
  });

  it("does not overwrite an issue another writer recorded before the lock", async () => {
    fake.respond = (call) => {
      if (call.method === "POST" && call.path.endsWith("/issues"))
        return JSON.stringify(issue(20));
    };
    const gh: github.GhRunner = async (args, input) => {
      const output = await fake.gh(args, input);
      if (args[2] === "POST" && args[3]?.endsWith("/issues"))
        await record("plant", 22);
      return output;
    };
    await expect(ticketCreate(options, root, { gh })).rejects.toThrow(
      "already records another issue (#22)",
    );
    expect(await recorded()).toHaveLength(1);
    expect(fake.children.size).toBe(0);
  });

  it("does not duplicate an event another writer recorded with the same issue", async () => {
    const gh: github.GhRunner = async (args, input) => {
      const output = await fake.gh(args, input);
      if (args[2] === "POST" && args[3]?.endsWith("/issues")) await record();
      return output;
    };
    await ticketCreate(options, root, { gh });
    expect(await recorded()).toHaveLength(1);
    expect(fake.children.has(20)).toBe(true);
  });

  it.each([
    "none",
    "several",
    "no-branch",
    "unknown",
    "no-remote",
    "empty-title",
    "empty-body",
    "missing-file",
    "unreadable-file",
    "bad-parent",
  ])("rejects %s before sending any request", async (scenario) => {
    if (scenario === "none") {
      options.run = "no-parent";
      await appendEvent(root, options.run, {
        type: "task.added",
        source: "host",
        task: "plant",
        title: "Plant",
        owner: "host",
        after: [],
        branch: "feat/plant",
      });
    }
    if (scenario === "several") {
      await appendEvent(root, run, {
        type: "phase.marked",
        source: "host",
        phase: "build",
        issues: [10, 11],
      });
    }
    if (scenario === "no-branch") {
      await addTask("plain");
      options.task = "plain";
    }
    if (scenario === "unknown") options.task = "missing";
    if (scenario === "no-remote")
      vi.mocked(github.detectRepo).mockResolvedValue(null);
    if (scenario === "empty-title") options.title = " \n";
    if (scenario === "empty-body")
      await writeFile(join(root, "body.md"), " \r\n");
    if (scenario === "missing-file") options.bodyFile = "missing.md";
    if (scenario === "unreadable-file") options.bodyFile = ".fenrir";
    if (scenario === "bad-parent") options.parent = "0";
    await expect(create()).rejects.toThrow(
      scenario === "none" || scenario === "several"
        ? "--parent"
        : scenario === "no-remote"
          ? "This project has no GitHub remote. The task cards are the sub-tickets."
          : undefined,
    );
    expect(fake.calls).toHaveLength(0);
  });

  it.each(["-1", "1.5", "1x", "", "9007199254740992"])(
    "rejects invalid parent %j",
    async (parent) => {
      options.parent = parent;
      await expect(create()).rejects.toThrow("positive GitHub issue number");
      expect(fake.calls).toHaveLength(0);
    },
  );

  it("uses the latest phase that names issues, deduplicates them, and allows an explicit parent", async () => {
    await appendEvent(root, run, {
      type: "phase.marked",
      source: "host",
      phase: "plan",
      issues: [12, 12],
    });
    await appendEvent(root, run, {
      type: "phase.marked",
      source: "host",
      phase: "build",
    });
    await create();
    expect(
      fake.calls.some((call) => call.path.endsWith("/12/sub_issues")),
    ).toBe(true);
    options.parent = "13";
    await create();
    expect(
      fake.calls.some((call) => call.path.includes("/13/sub_issues")),
    ).toBe(true);
  });

  it("works inside its own managed host session and rejects another run", async () => {
    vi.stubEnv("FENRIR_PROJECT", root);
    vi.stubEnv("FENRIR_RUN", run);
    await create();
    options.run = "other-run";
    await expect(create()).rejects.toThrow("cannot write to run");
  });

  async function dependentTask() {
    await addTask("water", "feat/water", ["plant", "soil", "review"]);
    await addTask("soil", "feat/soil");
    await addTask("review");
    await record("plant", 21);
    await record("soil", 22);
    options.task = "water";
  }

  it("adds every known blocker by database id and skips existing dependencies", async () => {
    await dependentTask();
    fake.blockers.add(21);
    await create();
    await create();
    expect(
      fake.posts().filter((call) => call.path.endsWith("/blocked_by")),
    ).toEqual([
      {
        method: "POST",
        path: "repos/example/garden/issues/20/dependencies/blocked_by",
        input: { issue_id: 1022 },
      },
    ]);
    expect(fake.blockers).toEqual(new Set([21, 22]));
    expect(
      fake.calls
        .filter(
          (call) => call.method === "GET" && call.path.includes("/blocked_by"),
        )
        .every((call) => call.path.endsWith("?per_page=100")),
    ).toBe(true);
  });

  it.each(["read", "lookup", "add"])(
    "warns and succeeds after a dependency %s failure, then retries missing ones",
    async (failure) => {
      await dependentTask();
      fake.fail = (call) =>
        failure === "read"
          ? call.method === "GET" && call.path.includes("/blocked_by")
          : failure === "lookup"
            ? call.path.endsWith("/21")
            : call.method === "POST" && call.input?.issue_id === 1021;
      expect(await create()).toBe(
        "#20 https://github.com/example/garden/issues/20",
      );
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining("dependency #21"),
      );
      if (failure !== "read") expect(fake.blockers.has(22)).toBe(true);
      fake.fail = undefined;
      await create();
      expect(fake.blockers).toEqual(new Set([21, 22]));
    },
  );

  it.each(["read", "lookup", "add"])(
    "validates dependency %s responses and warns on stderr",
    async (stage) => {
      await dependentTask();
      fake.respond = (call) => {
        if (
          (stage === "read" &&
            call.method === "GET" &&
            call.path.includes("/blocked_by")) ||
          (stage === "lookup" && call.path.endsWith("/21")) ||
          (stage === "add" &&
            call.method === "POST" &&
            call.input?.issue_id === 1021)
        )
          return JSON.stringify({ secret: "Fictitious private response" });
      };
      const stderr = vi.spyOn(console, "error").mockImplementation(() => {});
      expect(await ticketCreate(options, root, { gh: fake.gh })).toBe(
        "#20 https://github.com/example/garden/issues/20",
      );
      expect(stderr).toHaveBeenCalledWith(
        expect.stringContaining("dependency #21"),
      );
      expect(stderr.mock.calls.flat().join(" ")).toContain(
        "GitHub returned an invalid response",
      );
      expect(stderr.mock.calls.flat().join(" ")).not.toContain(
        "Fictitious private response",
      );
    },
  );

  it.each([
    ["list", "not json"],
    [
      "list",
      JSON.stringify([
        {
          ...issue(20),
          body: marker,
          html_url: "https://github.com.evil.test/20",
        },
      ]),
    ],
    ["create", JSON.stringify({ ...issue(20), id: "1020" })],
    ["link-list", JSON.stringify([{}])],
    [
      "link",
      JSON.stringify({
        ...issue(20),
        html_url: "http://github.com/example/garden/issues/20",
      }),
    ],
  ])(
    "validates the %s response without exposing it",
    async (stage, response) => {
      fake.respond = (call) => {
        if (
          (stage === "list" &&
            call.method === "GET" &&
            call.path.includes("state=all")) ||
          (stage === "create" &&
            call.method === "POST" &&
            call.path.endsWith("/issues")) ||
          (stage === "link-list" &&
            call.method === "GET" &&
            call.path.includes("/sub_issues")) ||
          (stage === "link" &&
            call.method === "POST" &&
            call.path.includes("/sub_issues"))
        )
          return response;
      };
      await expect(create()).rejects.toThrow(
        "GitHub returned an invalid response",
      );
      expect((await recorded()).length).toBe(stage.startsWith("link") ? 1 : 0);
    },
  );

  it.each([
    ["missing", "Install GitHub CLI (gh) and retry."],
    ["auth", "Run gh auth login and retry."],
    ["rate-limited", "GitHub rate limit reached. Retry later."],
    ["network", "Cannot reach GitHub. Check the connection."],
  ] as const)("keeps runGh's %s error", async (kind, message) => {
    fake.respond = () => {
      throw new github.GhError(kind, message);
    };
    await expect(create()).rejects.toThrow(message);
    expect(fake.posts()).toHaveLength(0);
  });

  it("sends title and body literally through a fake gh executable on both systems", async () => {
    const bin = join(root, "bin with spaces");
    await mkdir(bin);
    const command = join(bin, scriptName("gh"));
    const callsFile = join(root, "gh-calls.jsonl");
    const script = `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const input = fs.readFileSync(0, 'utf8');
fs.appendFileSync(${JSON.stringify(callsFile)}, JSON.stringify({ args, input }) + '\\n');
const method = args[2];
const path = args[3];
process.stdout.write(JSON.stringify(method === 'GET' ? [] : ${JSON.stringify(issue(20))}));
`;
    await writeFile(command, script);
    await chmod(command, 0o755);
    const env = withPath(bin);
    vi.stubEnv("PATH", env.PATH);
    if (env.PATHEXT) vi.stubEnv("PATHEXT", env.PATHEXT);
    options.title = 'Garden "quotes"\n$HOME `literal` 中文';
    const body = "Line 'one' \"two\"\r\n$() `echo` 中文\n";
    await writeFile(join(root, "body.md"), body);
    expect(await ticketCreate(options, root)).toBe(
      "#20 https://github.com/example/garden/issues/20",
    );
    const calls = (await readFile(callsFile, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { args: string[]; input: string });
    const created = calls.find(
      (call) =>
        call.args[2] === "POST" &&
        call.args[3] === "repos/example/garden/issues",
    );
    expect(created?.args).toEqual([
      "api",
      "--method",
      "POST",
      "repos/example/garden/issues",
      "--input",
      "-",
    ]);
    expect(JSON.parse(created?.input ?? "")).toEqual({
      title: options.title,
      body: `${body}\n${marker}`,
    });
  });
});
