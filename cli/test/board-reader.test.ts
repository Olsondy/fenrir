import {
  appendFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildRunDetail } from "../src/board/model.js";
import {
  BoardFileError,
  fileReadLimit,
  listRunIds,
  RunReader,
  readRunFile,
  requirementTitle,
} from "../src/board/reader.js";
import type { RunEvent } from "../src/events/schema.js";
import { beat, type HostRecord, writeHost } from "../src/host/state.js";

let root: string;
let directory: string;
let log: string;
const prefix = ".fenrir/runs/example";

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "fenrir-board-")));
  directory = join(root, prefix);
  log = join(directory, "events.jsonl");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true, maxRetries: 20 });
});

function marked(phase: "plan" | "build" = "plan", note?: string): RunEvent {
  return {
    type: "phase.marked",
    source: "host",
    run: "example",
    at: "2026-01-01T00:00:00.000Z",
    phase,
    ...(note === undefined ? {} : { note }),
  };
}

async function put(relative: string, content = "Example"): Promise<void> {
  const target = join(root, relative);
  await mkdir(join(target, ".."), { recursive: true });
  await writeFile(target, content);
}

async function inventory(directory: string): Promise<unknown[]> {
  const result: unknown[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const target = join(directory, entry.name);
    const info = await stat(target);
    result.push({
      name: entry.name,
      size: info.size,
      mtime: info.mtimeMs,
      children: entry.isDirectory()
        ? await inventory(target)
        : await readFile(target, "utf8"),
    });
  }
  return result;
}

describe("board reader", () => {
  it("lists only valid run directories in sorted order and handles missing directories", async () => {
    expect(await listRunIds(root)).toEqual([]);
    for (const name of [
      "z-last",
      "a_first",
      ".invalid",
      "bad name",
      "x".repeat(129),
      "0",
    ]) {
      await mkdir(join(root, ".fenrir/runs", name), { recursive: true });
    }
    await writeFile(join(root, ".fenrir/runs", "plain-file"), "Skip");
    expect(await listRunIds(root)).toEqual(["0", "a_first", "z-last"]);
  });

  it("returns a missing run without creating anything", async () => {
    const before = await inventory(root);
    expect(await new RunReader(root, "example").read()).toEqual({
      id: "example",
      project: basename(root),
      events: [],
      malformed_lines: 0,
      run: null,
      run_error: null,
      files: [],
      requirement_title: null,
      host_interrupted: false,
    });
    expect(await inventory(root)).toEqual(before);
  });

  it("shows a legacy light level as lite in the board model", async () => {
    await put(
      `${prefix}/events.jsonl`,
      `${JSON.stringify({ ...marked(), level: "light" })}\n`,
    );
    const snapshot = await new RunReader(root, "example").read();
    expect(snapshot.malformed_lines).toBe(0);
    expect(buildRunDetail(snapshot).summary.level).toBe("lite");
  });

  it("reads appended bytes once, retains torn lines and strips CRLF", async () => {
    await mkdir(directory, { recursive: true });
    const first = marked();
    const second = marked("build");
    const line = JSON.stringify(second);
    await writeFile(log, `${JSON.stringify(first)}\r\n${line.slice(0, 20)}`);
    const reader = new RunReader(root, "example");
    const initial = await reader.read();
    expect(initial.events).toEqual([first]);
    expect(initial.malformed_lines).toBe(0);
    expect((await reader.read()).events).toEqual([first]);
    await appendFile(log, `${line.slice(20)}\n`);
    expect((await reader.read()).events).toEqual([first, second]);
    expect(initial.events).toEqual([first]);
    await appendFile(
      log,
      JSON.stringify(marked("plan", "Complete but no newline")),
    );
    expect((await reader.read()).events).toEqual([first, second]);
    await appendFile(log, "\n");
    expect((await reader.read()).events).toHaveLength(3);
    expect((await reader.read()).events).toHaveLength(3);
  });

  it("keeps raw pending bytes when a UTF-8 character is split across appends", async () => {
    await mkdir(directory, { recursive: true });
    const expected = marked("build", "正在检查 🐺");
    const bytes = Buffer.from(`${JSON.stringify(expected)}\n`);
    const split = bytes.indexOf(Buffer.from("检")) + 1;
    await writeFile(log, bytes.subarray(0, split));
    const reader = new RunReader(root, "example");
    expect(await reader.read()).toMatchObject({
      events: [],
      malformed_lines: 0,
    });
    await appendFile(log, bytes.subarray(split));
    expect(await reader.read()).toMatchObject({
      events: [expected],
      malformed_lines: 0,
    });
  });

  it("counts malformed complete lines once and ignores blank or pending lines", async () => {
    await mkdir(directory, { recursive: true });
    await writeFile(
      log,
      `\n  \r\nnot json\n{}\n${JSON.stringify(marked())}\n{"unfinished":`,
    );
    const reader = new RunReader(root, "example");
    expect(await reader.read()).toMatchObject({
      events: [marked()],
      malformed_lines: 2,
    });
    expect((await reader.read()).malformed_lines).toBe(2);
    await appendFile(log, "true}\n");
    expect((await reader.read()).malformed_lines).toBe(3);
  });

  it("starts over after truncation and resets pending bytes and malformed counts", async () => {
    await mkdir(directory, { recursive: true });
    await writeFile(
      log,
      `${JSON.stringify(marked("plan", "x".repeat(100)))}\nbad\n{"partial":`,
    );
    const reader = new RunReader(root, "example");
    expect((await reader.read()).malformed_lines).toBe(1);
    await writeFile(log, `${JSON.stringify(marked("build"))}\n`);
    expect(await reader.read()).toMatchObject({
      events: [marked("build")],
      malformed_lines: 0,
    });
    await rm(log);
    expect(await reader.read()).toMatchObject({
      events: [],
      malformed_lines: 0,
    });
    await writeFile(log, `${JSON.stringify(marked())}\n`);
    expect((await reader.read()).events).toEqual([marked()]);
  });

  it("reads run.json afresh, distinguishes missing from invalid and uses one-line errors", async () => {
    const reader = new RunReader(root, "example");
    expect(await reader.read()).toMatchObject({ run: null, run_error: null });
    const file = `${prefix}/run.json`;
    await put(file, "{");
    let result = await reader.read();
    expect(result.run).toBeNull();
    expect(result.run_error).toBeTruthy();
    expect(result.run_error).not.toMatch(/[\r\n]/);
    await put(file, JSON.stringify({ id: "example", agents: ["invalid"] }));
    result = await reader.read();
    expect(result.run).toBeNull();
    expect(result.run_error).toBeTruthy();
    expect(result.run_error).not.toMatch(/[\r\n]/);
    await put(file, JSON.stringify({ id: "example", agents: [] }));
    expect(await reader.read()).toMatchObject({
      run: { id: "example", agents: [] },
      run_error: null,
    });
    await rm(join(root, file));
    await mkdir(join(root, file));
    expect(await reader.read()).toMatchObject({
      run: null,
      run_error: expect.any(String),
    });
  });

  it("lists only host documents and recursive prototype files, without modifying them", async () => {
    const included = [
      "plan.md",
      "notes.md",
      "cards/one.md",
      "receipts/one.md",
      "reviews/one.md",
      "prompts/one.md",
      "prototype/index.html",
      "prototype/assets/main.js",
      "prototype/assets/icon.svg",
    ];
    const excluded = [
      "events.jsonl",
      "run.json",
      "plain.txt",
      "logs/trace.md",
      "messages/note.md",
      "cards/read.txt",
      "cards/nested/deep.md",
      "other/file.md",
      "prototype/logs/trace.md",
      "prototype/messages/note.md",
      "prototype/run.json",
      "prototype/events.jsonl",
    ];
    for (const file of [...included, ...excluded]) {
      await put(`${prefix}/${file}`);
    }
    await put("docs/interface.md");
    const before = await inventory(root);
    const reader = new RunReader(root, "example");
    expect((await reader.read()).files).toEqual(
      included.map((file) => `${prefix}/${file}`).sort(),
    );
    await reader.read();
    await listRunIds(root);
    await readRunFile(root, ["docs/interface.md"], "docs/interface.md");
    expect(await inventory(root)).toEqual(before);
  });
});

describe("interrupted host", () => {
  const at = "2026-01-01T00:00:00.000Z";
  const host: HostRecord = {
    run: "example",
    branch: "feat/garden",
    base: "main",
    base_commit: "a".repeat(40),
    head: "b".repeat(40),
    after_run: null,
    session_id: null,
    state: "running",
    supervisor: "one",
    turns: 1,
    turn_limit: 30,
    turn: null,
    turn_news: null,
    probed: true,
    briefed: true,
    resumed: false,
    queue: [],
    start_failures: [],
    chain_results: [],
    chain: null,
    queue_break: null,
    fresh: false,
    delivered: [],
    answers: [],
    answered: [],
    user_answers: [],
    checks_reported: null,
    reminders: 0,
    denied: [],
    board: null,
    message: "",
    reason: null,
    note: null,
    stop: null,
    started_at: at,
    updated_at: at,
  };
  const interrupted = async () =>
    (await new RunReader(root, "example").read()).host_interrupted;

  it("is one that should be at work without a supervisor", async () => {
    await mkdir(directory, { recursive: true });
    expect(await interrupted()).toBe(false);
    await writeHost(root, host);
    expect(await interrupted()).toBe(true);
    await beat(root, "example");
    expect(await interrupted()).toBe(false);
  });

  it("is not one that waits for the user, nor an unreadable record", async () => {
    await mkdir(directory, { recursive: true });
    await writeHost(root, { ...host, state: "blocked" });
    expect(await interrupted()).toBe(false);
    await put(`${prefix}/host.json`, "{");
    expect(await interrupted()).toBe(false);
  });
});

describe("requirement title", () => {
  it.each([
    ["# Raise the beds\n\n## Goal", "Raise the beds"],
    ["Intro\r\n\r\n## Raise the `beds` ##\r\nText", "Raise the beds"],
    ["# Requirement: raise the beds (issue #7)", "Raise the beds (issue #7)"],
    ["```sh\n# a comment\n```\n# Raise the beds", "Raise the beds"],
    ["#hashtag and text", null],
    ["", null],
  ])("reads the first heading of %j", (text, title) => {
    expect(requirementTitle(text)).toBe(title);
  });

  it("reaches the run's summary, and a run without the file has none", async () => {
    const reader = new RunReader(root, "example");
    await put(`${prefix}/events.jsonl`, "");
    expect((await reader.read()).requirement_title).toBeNull();
    await put(`${prefix}/requirement.md`, "# Raise the beds");
    const snapshot = await reader.read();
    expect(buildRunDetail(snapshot).summary).toMatchObject({
      title: null,
      requirement_title: "Raise the beds",
    });
  });
});

describe("board file access", () => {
  it("reads allowed documents and normalizes both separator styles", async () => {
    await put(`${prefix}/cards/one.md`, "Card 🐺");
    const allowed = [`${prefix}/cards/one.md`];
    const result = await readRunFile(
      root,
      allowed,
      ".fenrir\\runs\\example\\cards\\one.md",
    );
    expect(result).toEqual({
      path: allowed[0],
      content: "Card 🐺",
      size: Buffer.byteLength("Card 🐺"),
      truncated: false,
    });
    expect(
      await readRunFile(
        root,
        [allowed[0]?.replace(/\//g, "\\") ?? ""],
        `${prefix}/cards/./one.md`,
      ),
    ).toEqual(result);
    await put("docs/reference.md", "Reference");
    expect(
      (await readRunFile(root, ["docs/reference.md"], "docs/reference.md"))
        .content,
    ).toBe("Reference");
  });

  it.each([
    "../outside.md",
    "cards/../plan.md",
    "cards\\..\\plan.md",
    "/absolute.md",
    "C:\\outside.md",
    "C:/outside.md",
    "C:outside.md",
    "\\\\server\\share\\outside.md",
    ".git/config",
    "./.git/config",
    ".GIT/config",
    `${prefix}/logs/trace.md`,
    `${prefix}/messages/note.md`,
    `${prefix}/prototype/logs/trace.md`,
    `${prefix}/prototype/messages/note.md`,
    `${prefix}/run.json`,
    `${prefix}/events.jsonl`,
    `${prefix}/RUN.JSON`,
    "bad\0name.md",
  ])("rejects forbidden paths even when allowlisted: %s", async (target) => {
    await expect(readRunFile(root, [target], target)).rejects.toMatchObject({
      status: 403,
      name: "BoardFileError",
    });
  });

  it("requires allowlisting and distinguishes missing files from access denial", async () => {
    await put("docs/exists.md");
    await expect(
      readRunFile(root, [], "docs/exists.md"),
    ).rejects.toBeInstanceOf(BoardFileError);
    await expect(readRunFile(root, [], "docs/exists.md")).rejects.toMatchObject(
      {
        status: 403,
      },
    );
    await expect(
      readRunFile(root, ["docs/missing.md"], "docs/missing.md"),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      readRunFile(root, ["docs/exists.md/child"], "docs/exists.md/child"),
    ).rejects.toMatchObject({ status: 404 });
    await expect(readRunFile(root, ["docs"], "docs")).rejects.toMatchObject({
      status: 403,
    });
    expect(new BoardFileError(404).message).toBe("File not found");
  });

  it("rejects a symlink escape after realpath resolution", async (context) => {
    await mkdir(join(root, "project"));
    await put("outside.md", "Private");
    try {
      await symlink(
        join(root, "outside.md"),
        join(root, "project", "escape.md"),
        "file",
      );
    } catch {
      context.skip();
      return;
    }
    await expect(
      readRunFile(join(root, "project"), ["escape.md"], "escape.md"),
    ).rejects.toMatchObject({ status: 403 });
  });

  it("rejects a listed path that leads through a link to a forbidden file inside the project", async (context) => {
    await put(".fenrir/runs/r1/logs/agent.log", "raw agent output");
    await mkdir(join(root, ".fenrir/runs/r1/prototype"), { recursive: true });
    try {
      // A directory junction needs no privileges on Windows; elsewhere it is a symlink.
      await symlink(
        join(root, ".fenrir/runs/r1/logs"),
        join(root, ".fenrir/runs/r1/prototype/link"),
        "junction",
      );
    } catch {
      context.skip();
      return;
    }
    const path = ".fenrir/runs/r1/prototype/link/agent.log";
    await expect(readRunFile(root, [path], path)).rejects.toMatchObject({
      status: 403,
    });
  });

  it("serves files of runs whose id is logs, messages or prompts", async () => {
    for (const id of ["logs", "messages", "prompts"]) {
      const path = `.fenrir/runs/${id}/plan.md`;
      await put(path, `# ${id}`);
      await expect(readRunFile(root, [path], path)).resolves.toMatchObject({
        content: `# ${id}`,
      });
    }
  });

  it("caps bytes and drops a multi-byte character cut at the limit", async () => {
    const text = `${"a".repeat(fileReadLimit - 1)}🐺ending`;
    await put("large.md", text);
    expect(await readRunFile(root, ["large.md"], "large.md")).toEqual({
      path: "large.md",
      content: "a".repeat(fileReadLimit - 1),
      size: Buffer.byteLength(text),
      truncated: true,
    });
    const exact = `${"a".repeat(fileReadLimit - 4)}🐺`;
    await put("exact.md", exact);
    expect(await readRunFile(root, ["exact.md"], "exact.md")).toEqual({
      path: "exact.md",
      content: exact,
      size: fileReadLimit,
      truncated: false,
    });
    await put("empty.md", "");
    expect(await readRunFile(root, ["empty.md"], "empty.md")).toEqual({
      path: "empty.md",
      content: "",
      size: 0,
      truncated: false,
    });
  });
});
