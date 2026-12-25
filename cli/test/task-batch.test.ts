import {
  access,
  appendFile,
  mkdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { stringify } from "yaml";
import { entryCommand, parseBatch } from "../src/commands/batch.js";
import { mark, taskAdd, taskBatch, taskSet } from "../src/commands/task.js";
import { appendEvents, eventsFile, readEvents } from "../src/events/log.js";
import type { NewEvent } from "../src/events/schema.js";
import { reduceTasks } from "../src/events/tasks.js";
import { PROJECT_ENV, RUN_ENV } from "../src/run/select.js";
import { cli as runCli } from "./helpers/cli.js";
import { createRepoTemplate, type RepoTemplate } from "./helpers/git-repo.js";
import { within } from "./helpers/timing.js";

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, appendFile: vi.fn(actual.appendFile) };
});

let root: string;
let template: RepoTemplate;
const batch = (text: string, run = "example", cwd = root) =>
  taskBatch({ run }, cwd, Readable.from([Buffer.from(text)]));

beforeAll(async () => {
  template = await createRepoTemplate({
    files: {
      "worker.md": "Worker.",
      ".fenrir/config.yaml": stringify({
        roles: { worker: { kind: "codex", instructions: "worker.md" } },
        plan_partner: "worker",
        review: { role: "worker", max_cycles: 1 },
      }),
    },
  });
});

beforeEach(async () => {
  root = await template.copy("fenrir-batch");
  vi.stubEnv(RUN_ENV, undefined);
  vi.stubEnv(PROJECT_ENV, undefined);
  vi.mocked(appendFile).mockClear();
});

afterAll(async () => template.dispose());

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.mocked(appendFile).mockRestore();
  await rm(root, { recursive: true, force: true, maxRetries: 20 });
});

async function cli(text: string | Buffer, args: string[] = []) {
  return runCli(
    ["task", "batch", "--run", "example", ...args],
    root,
    undefined,
    text,
    within(0.5),
  );
}

describe("task batch", () => {
  it("records canonical levels through mark and batch, including the legacy alias", async () => {
    const first = await runCli(
      ["mark", "plan", "--run", "example", "--level", "light"],
      root,
    );
    expect(first).toMatchObject({ code: 0, stderr: "" });
    expect(
      (await cli("mark build --level light\nmark review --level full\nmark ci"))
        .code,
    ).toBe(0);
    const log = await readFile(eventsFile(root, "example"), "utf8");
    expect(
      log
        .trimEnd()
        .split("\n")
        .map((line) => JSON.parse(line)),
    ).toMatchObject([
      { type: "phase.marked", level: "lite" },
      { type: "phase.marked", level: "lite" },
      { type: "phase.marked", level: "full" },
      { type: "phase.marked", phase: "ci" },
    ]);
  });

  it("rejects invalid levels without creating a run in either form", async () => {
    const result = await runCli(
      ["mark", "plan", "--run", "example", "--level", "quick"],
      root,
    );
    expect(result.code).toBe(1);
    expect(result.stderr.trim()).toBe(
      'Invalid level "quick". Use lite or full.',
    );
    await expect(
      batch("mark plan --level lite\nmark review --level quick"),
    ).rejects.toThrow('Line 2: Invalid level "quick". Use lite or full.');
    await expect(access(join(root, ".fenrir/runs/example"))).rejects.toThrow();
  });

  it("records a mixed batch with dependencies through the CLI's stdin", async () => {
    const result = await cli(
      [
        'add signoff --title "Plan #64" --owner user',
        'set signoff done --note "Option A"',
        "mark build",
        'add card-1 --title "Fix #64" --owner worker --after signoff',
        "add review --title Review --owner worker --after card-1",
        'set card-1 rework --by review --note "Fix it"',
      ].join("\n"),
    );
    expect(result).toMatchObject({ code: 0, stderr: "" });
    expect(result.stdout.trim()).toBe(
      "Recorded 6 updates in run example: 3 tasks added, 2 statuses set, phase build.",
    );
    expect(reduceTasks(await readEvents(root, "example"))).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "card-1",
          after: ["signoff"],
          status: "rework",
        }),
        expect.objectContaining({
          id: "signoff",
          status: "done",
          note: "Option A",
        }),
      ]),
    );
    expect((await readEvents(root, "example")).at(-1)).toMatchObject({
      type: "task.status",
      task: "card-1",
      by: "review",
    });
  });

  it("preserves Chinese, quotes, multiline notes, paths, literals, CRLF and a BOM", async () => {
    const text =
      '\uFEFF\r\nadd a --title 修复" #64" --owner worker\r\n' +
      String.raw`set a done --note '中文 $HOME C:\work\repo "literal"` +
      "\r\n下一行" +
      "'\r\n" +
      String.raw`mark review --note "中文 \"quoted\" \\ C:\work" --issue 64 --issue 65`;
    expect(parseBatch(text).problems).toEqual([]);
    expect((await cli(text)).code).toBe(0);
    expect(await readEvents(root, "example")).toMatchObject([
      { type: "task.added", title: "修复 #64" },
      {
        type: "task.status",
        note: `${String.raw`中文 $HOME C:\work\repo "literal"`}\n下一行`,
      },
      {
        type: "phase.marked",
        note: String.raw`中文 "quoted" \ C:\work`,
        issues: [64, 65],
      },
    ]);
    expect(parseBatch('mark plan --note ""').entries).toMatchObject([
      { options: { note: "" } },
    ]);
  });

  it("reads a UTF-8 file relative to the caller and ignores terminal stdin", async () => {
    await mkdir(join(root, "input"));
    await writeFile(
      join(root, "input/updates.txt"),
      '\uFEFFmark plan --note "中文"',
    );
    const input = Object.assign(Readable.from([]), { isTTY: true });
    expect(
      await taskBatch(
        { run: "example", file: "updates.txt" },
        join(root, "input"),
        input,
      ),
    ).toBe("Recorded 1 update in run example: phase plan.");
    expect(await readEvents(root, "example")).toMatchObject([{ note: "中文" }]);
    expect(await cli("", ["--file", "input/updates.txt"])).toMatchObject({
      code: 0,
      stderr: "",
    });
  });

  for (const source of ["file", "stdin"]) {
    it.each(["GBK", "UTF-16"])(
      `rejects %s bytes from ${source} without changing the log`,
      async (encoding) => {
        await mark("plan", { run: "example" }, root);
        const before = await readFile(eventsFile(root, "example"));
        const text = 'mark review --note "中文"';
        const bytes =
          encoding === "GBK"
            ? Buffer.concat([
                Buffer.from('mark review --note "'),
                Buffer.from([0xd6, 0xd0, 0xce, 0xc4]),
                Buffer.from('"'),
              ])
            : Buffer.concat([
                Buffer.from([0xff, 0xfe]),
                Buffer.from(text, "utf16le"),
              ]);
        let args: string[] = [];
        if (source === "file") {
          await writeFile(join(root, "bad.txt"), bytes);
          args = ["--file", "bad.txt"];
        }
        if (source === "stdin" && encoding === "GBK") {
          const result = await cli(bytes, args);
          expect(result.code).toBe(1);
          expect(result.stderr).toContain(
            "Batch input is not UTF-8. Save the input as UTF-8.",
          );
        } else {
          const input = Readable.from([bytes]);
          await expect(
            taskBatch(
              {
                run: "example",
                ...(source === "file" ? { file: "bad.txt" } : {}),
              },
              root,
              input,
            ),
          ).rejects.toMatchObject({
            message: "Batch input is not UTF-8. Save the input as UTF-8.",
          });
        }
        expect(await readFile(eventsFile(root, "example"))).toEqual(before);
      },
    );
  }

  it("lists independent problems in line order, suppresses cascades, and creates no run", async () => {
    const text = [
      "add a --title A --owner unknown",
      "add b --title B --owner worker --after a",
      "set b done",
      "add c --title C",
      "set c done",
      "set missing done",
      "mark nowhere",
      "mark plan --bogus",
    ].join("\n");
    const result = await cli(text);
    expect(result.code).toBe(1);
    expect(result.stderr.split("\n").filter(Boolean)).toEqual([
      "Nothing was recorded.",
      'Line 1: Unknown owner "unknown". Use one of: host, user, worker.',
      "Line 4: required option '--owner <who>' not specified",
      'Line 6: Unknown task "missing" in run "example". Add it with fenrir task add.',
      'Line 7: Invalid phase "nowhere". Use one of: plan, signoff, build, review, ci, merge.',
      "Line 8: unknown option '--bogus'",
    ]);
    await expect(access(join(root, ".fenrir/runs/example"))).rejects.toThrow();
  });

  it("names only the tasks that are really missing beside a failed add", async () => {
    await expect(
      batch(
        [
          "add a --title A --owner unknown",
          'set a rework --by ghost --note "Fix"',
          "add b --title B --owner worker --after a --after ghost",
        ].join("\n"),
      ),
    ).rejects.toThrow(
      [
        "Nothing was recorded.",
        'Line 1: Unknown owner "unknown". Use one of: host, user, worker.',
        'Line 2: Unknown --by task "ghost" in run "example". Add it first.',
        'Line 3: Unknown --after task(s) in run "example": ghost. Add them first.',
      ].join("\n"),
    );
  });

  it("leaves an existing log byte-for-byte unchanged after semantic and syntax errors", async () => {
    await taskAdd("a", { run: "example", title: "A", owner: "worker" }, root);
    const before = await readFile(eventsFile(root, "example"));
    await expect(
      batch("set a done\nmark plan\nset a failed\nmark review --bad"),
    ).rejects.toThrow("Line 3:");
    expect(await readFile(eventsFile(root, "example"))).toEqual(before);
  });

  it.each([
    [" \t\r\n", "at least one entry"],
    [
      'mark plan\n\nset a done --note "open\nquote',
      "Line 3: Unterminated quote starting on line 3.",
    ],
    ["mark plan --run other", "unknown option '--run'"],
    ["delete a", 'Unknown entry "delete"'],
    ["mark plan extra", "too many arguments"],
    ["mark plan --help", "unknown option '--help'"],
  ])("rejects invalid input %j", async (text, message) => {
    await expect(batch(text)).rejects.toThrow(message);
    await expect(access(join(root, ".fenrir/runs/example"))).rejects.toThrow();
  });

  it("fails immediately for terminal stdin and reports a missing file", async () => {
    const input = Object.assign(
      new Readable({
        read() {
          throw new Error("Must not read a terminal");
        },
      }),
      { isTTY: true },
    );
    await expect(taskBatch({ run: "example" }, root, input)).rejects.toThrow(
      /stdin.*heredoc.*--file/,
    );
    await expect(
      taskBatch({ run: "example", file: "missing.txt" }, root),
    ).rejects.toThrow("ENOENT");
    await expect(access(join(root, ".fenrir/runs/example"))).rejects.toThrow();
  });

  it("uses the review verdicts earlier in this batch to decide merge", async () => {
    await batch(
      "add review-1 --title Review --owner worker\nadd review-2 --title Review --owner worker",
    );
    const before = await readFile(eventsFile(root, "example"));
    await expect(
      batch(
        'set review-1 done --verdict needs_changes --note "Fix"\nmark merge',
      ),
    ).rejects.toThrow('Line 2: Review "review-1" asked for changes');
    expect(await readFile(eventsFile(root, "example"))).toEqual(before);
    await taskSet(
      "review-1",
      "done",
      { run: "example", verdict: "needs_changes", note: "Fix" },
      root,
    );
    expect(
      await batch("set review-2 done --verdict passed\nmark merge"),
    ).toContain("1 status set, phase merge.");
    expect((await readEvents(root, "example")).at(-1)).toMatchObject({
      phase: "merge",
    });
  });

  it("uses the lite merge decision to close a review that requested a correction", async () => {
    await batch(
      'mark build --level lite\nadd review --title Review --owner worker\nset review done --verdict needs_changes --note "Fix"\nadd merge --title Merge --owner user --after review',
    );
    await expect(batch("mark merge")).rejects.toThrow(
      "Finish the corrections and ask the user in a task added with --owner user --after review",
    );
    expect(await batch("set merge done\nmark merge")).toContain("phase merge");
  });

  it("does not load configuration without add, and names only the last phase", async () => {
    await taskAdd("a", { run: "example", title: "A", owner: "worker" }, root);
    await rm(join(root, ".fenrir/config.yaml"));
    expect(await batch("set a done\nmark review\nmark ci")).toBe(
      "Recorded 3 updates in run example: 1 status set, phase ci.",
    );
    expect(await batch("mark plan", "fresh")).toBe(
      "Recorded 1 update in run fresh: phase plan.",
    );
  });

  it("refuses another run from a managed host", async () => {
    vi.stubEnv(RUN_ENV, "own");
    vi.stubEnv(PROJECT_ENV, root);
    await expect(batch("mark plan")).rejects.toThrow(
      'cannot write to run "example"',
    );
    await expect(access(join(root, ".fenrir/runs/example"))).rejects.toThrow();
  });

  it("appends every event once while holding the state lock", async () => {
    const actual =
      await vi.importActual<typeof import("node:fs/promises")>(
        "node:fs/promises",
      );
    vi.mocked(appendFile).mockImplementationOnce(async (...args) => {
      await access(join(root, ".fenrir/runs/.state.lock"));
      expect(String(args[1]).trim().split("\n")).toHaveLength(3);
      return actual.appendFile(...args);
    });
    await batch("add a --title A --owner worker\nset a done\nmark review");
    expect(appendFile).toHaveBeenCalledTimes(1);
    await expect(
      access(join(root, ".fenrir/runs/.state.lock")),
    ).rejects.toThrow();
  });

  it("keeps single mark unlocked and its success output unchanged", async () => {
    const lock = join(root, ".fenrir/runs/.state.lock");
    await mkdir(lock, { recursive: true });
    expect(await mark("plan", { run: "example" }, root)).toBe(
      "Run example is in phase plan.",
    );
    expect(await readEvents(root, "example")).toMatchObject([
      { phase: "plan" },
    ]);
  });

  it("reports the same semantic errors as the single commands", async () => {
    const cases = [
      {
        text: "add a --title A --owner worker --after missing --after missing",
        single: () =>
          taskAdd(
            "a",
            {
              run: "example",
              title: "A",
              owner: "worker",
              after: ["missing", "missing"],
            },
            root,
          ),
      },
      {
        text: "add a --title A --owner missing",
        single: () =>
          taskAdd("a", { run: "example", title: "A", owner: "missing" }, root),
      },
      {
        text: "set a failed",
        single: () => taskSet("a", "failed", { run: "example" }, root),
      },
      {
        text: "mark plan --issue nope",
        single: () => mark("plan", { run: "example", issue: ["nope"] }, root),
      },
    ];
    for (const entry of cases) {
      let message: string | undefined;
      try {
        await entry.single();
      } catch (error) {
        if (!(error instanceof Error)) throw error;
        message = error.message;
      }
      expect(message).toBeDefined();
      await expect(batch(entry.text)).rejects.toThrow(
        `Nothing was recorded.\nLine 1: ${message}`,
      );
    }
  });

  it("validates all appended events before creating a run", async () => {
    await expect(
      appendEvents(root, "bad", [
        { source: "host", type: "phase.marked", phase: "plan" },
        {
          source: "host",
          type: "phase.marked",
          phase: "invalid",
        } as unknown as NewEvent,
      ]),
    ).rejects.toThrow();
    expect(appendFile).not.toHaveBeenCalled();
    await expect(access(join(root, ".fenrir/runs/bad"))).rejects.toThrow();
  });

  it("shares every option definition between the entry commands and the batch parser", () => {
    for (const [kind, args] of [
      ["add", "a --title A --owner worker --after b"],
      ["set", "a rework --note Fix --by b --ref proof.txt"],
      [
        "mark",
        "review --note Review --title Title --issue 64 --issue 65 --level lite",
      ],
    ] as const) {
      const command = entryCommand(kind);
      command.parse(args.split(" "), { from: "user" });
      expect(parseBatch(`${kind} ${args}`).entries).toMatchObject([
        { options: command.opts() },
      ]);
    }
  });
});
