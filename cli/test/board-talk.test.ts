import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  blocks,
  messageBody,
  participants,
  preview,
  talkWith,
} from "../board-ui/lib/talk.js";
import { readMessage } from "../src/board/message.js";
import { buildRunDetail, replayLog } from "../src/board/model.js";
import type { RunSnapshot } from "../src/board/types.js";
import { excerptLimit, excerptOf } from "../src/events/excerpt.js";
import {
  eventSchema,
  type NewEvent,
  type RunEvent,
} from "../src/events/schema.js";

const worktree = "D:\\work\\demo\\.worktree\\feat\\x";
const at = (second: number) =>
  new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString();

function log(...values: NewEvent[]): RunEvent[] {
  return values.map((value, second) =>
    eventSchema.parse({ ...value, run: "demo", at: at(second) }),
  );
}
const add = (task: string, owner: string): NewEvent => ({
  source: "host",
  type: "task.added",
  task,
  title: `Title ${task}`,
  owner,
  after: [],
});
const set = (
  task: string,
  status: Extract<NewEvent, { type: "task.status" }>["status"],
  more: { note?: string; verdict?: "passed" | "needs_changes" } = {},
): NewEvent => ({ source: "host", type: "task.status", task, status, ...more });
const dispatched = (
  attempt: number,
  sent?: Extract<NewEvent, { type: "agent.dispatched" }>["sent"],
): NewEvent => ({
  source: "cli",
  type: "agent.dispatched",
  agent: "agent-a",
  attempt,
  role: "worker",
  kind: "codex",
  branch: "feat/x",
  task: "card",
  resumed: attempt > 1,
  ...(sent ? { sent } : {}),
});
const exited = (
  attempt: number,
  reply?: Extract<NewEvent, { type: "agent.exited" }>["reply"],
  status: "succeeded" | "failed" = "succeeded",
): NewEvent => ({
  source: "cli",
  type: "agent.exited",
  agent: "agent-a",
  attempt,
  status,
  exit_code: 0,
  recovered: false,
  ...(reply ? { reply } : {}),
});
const said = (detail: string): NewEvent => ({
  source: "agent",
  type: "agent.activity",
  agent: "agent-a",
  attempt: 1,
  kind: "message",
  summary: "short",
  detail,
});

function snapshot(events: RunEvent[], finalMessage = ""): RunSnapshot {
  return {
    id: "demo",
    project: "demo",
    events,
    malformed_lines: 0,
    run_error: null,
    files: [],
    requirement_title: null,
    host_interrupted: false,
    run: {
      id: "demo",
      agents: [
        {
          name: "agent-a",
          role: "worker",
          kind: "codex",
          session_id: null,
          pid: null,
          worktree,
          log: "agent.log",
          status: "succeeded",
          exit_code: 0,
          started_at: at(0),
          ended_at: at(9),
          reported_at: null,
          attempt: 1,
          final_message_file: finalMessage,
        },
      ],
    },
  };
}

describe("run conversation", () => {
  it("orders dispatch, reply, judgment, question and answer", () => {
    const { talk } = buildRunDetail(
      snapshot(
        log(
          { source: "host", type: "phase.marked", phase: "build" },
          add("card", "worker"),
          add("choice", "user"),
          dispatched(1, {
            file: "a.sent.txt",
            excerpt: "Do it",
            chars: 5,
            start: 3,
            end: 8,
          }),
          exited(1, {
            file: "a.txt",
            excerpt: `See ${worktree}\\src\\a.ts`,
            chars: 4 + worktree.length + 9,
          }),
          set("card", "rework", { note: "Missing test" }),
          set("choice", "waiting-user", { note: "A or B?" }),
          set("choice", "done", { note: "B" }),
          set("card", "done"),
        ),
      ),
    );
    expect(talk).toMatchObject([
      { type: "phase", phase: "build" },
      { from: "host", to: "worker", text: "Do it", complete: true },
      {
        from: "worker",
        to: "host",
        text: "See src\\a.ts",
        complete: true,
        took_ms: 1000,
      },
      { type: "judgment", who: "worker", status: "rework" },
      { from: "host", to: "user", text: "A or B?", status: null },
      { from: "user", to: "host", text: "B", status: null },
    ]);
  });

  it("keeps an unanswered question open and marks a failed reply", () => {
    const { talk } = buildRunDetail(
      snapshot(
        log(
          add("card", "worker"),
          dispatched(1),
          exited(1, undefined, "failed"),
          set("card", "waiting-user", { note: "Retry?" }),
        ),
      ),
    );
    expect(talk).toMatchObject([
      { to: "worker", text: null, complete: false },
      { from: "worker", text: null, status: "failed" },
      { to: "user", status: "waiting-user" },
    ]);
  });

  it("shows a review verdict without a note, and older replies from activity", () => {
    const { talk } = buildRunDetail(
      snapshot(
        log(
          add("card", "worker"),
          dispatched(1),
          said("The whole answer"),
          exited(1),
          set("card", "done", { verdict: "passed" }),
        ),
      ),
    );
    expect(talk).toMatchObject([
      { text: null },
      { text: "The whole answer", complete: false },
      { type: "judgment", verdict: "passed", text: null },
    ]);
  });

  it("is limited by until and equal when replayed from an export", () => {
    const source = snapshot(
      log(
        add("card", "worker"),
        dispatched(1, {
          file: "a.sent.txt",
          excerpt: `Edit ${worktree}\\a.ts`,
          chars: 5 + worktree.length + 5,
          start: 0,
          end: 40,
        }),
        exited(1, {
          file: "a.txt",
          excerpt: `${worktree}\\a.ts`,
          chars: 900,
        }),
      ),
    );
    expect(buildRunDetail(source, { until: 2 }).talk).toHaveLength(1);
    for (const until of [0, 1, 2, 3]) {
      expect(buildRunDetail(replayLog(source), { until }).talk).toEqual(
        buildRunDetail(source, { until }).talk,
      );
    }
    expect(JSON.stringify(replayLog(source))).not.toContain("demo\\\\.work");
  });

  it("never cuts an excerpt inside a surrogate pair", () => {
    const text = `${"a".repeat(excerptLimit - 1)}😀b`;
    expect(excerptOf(text)).toEqual({
      excerpt: "a".repeat(excerptLimit - 1),
      chars: excerptLimit + 2,
    });
    expect(excerptOf("short")).toEqual({ excerpt: "short", chars: 5 });
  });
});

describe("whole messages", () => {
  let root: string;
  let messages: string;
  beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), "fenrir-talk-")));
    messages = join(root, ".fenrir/runs/demo/messages");
    await mkdir(messages, { recursive: true });
    await writeFile(join(root, ".fenrir/runs/demo/run.json"), "secret");
  });
  afterEach(() => rm(root, { recursive: true, force: true, maxRetries: 20 }));

  it("splits what was sent into role, prompt and attached diff", async () => {
    await writeFile(join(messages, "a.sent.txt"), "Role.\n\nTask.\n\nDiff");
    const source = snapshot(
      log(
        dispatched(1, {
          file: "a.sent.txt",
          excerpt: "Task.",
          chars: 5,
          start: 7,
          end: 12,
        }),
      ),
    );
    expect(await readMessage(root, source, "agent-a", 1, "sent")).toEqual({
      role: "Role.",
      text: "Task.",
      attached: "Diff",
      truncated: false,
    });
  });

  it("finds an older reply through run.json, for its own attempt only", async () => {
    await writeFile(join(messages, "old.txt"), "Old reply");
    const source = snapshot(
      log(dispatched(1), exited(1)),
      "D:\\moved\\messages\\old.txt",
    );
    expect(
      await readMessage(root, source, "agent-a", 1, "reply"),
    ).toMatchObject({ text: "Old reply" });
    for (const [agent, attempt, side] of [
      ["agent-a", 2, "reply"],
      ["agent-a", 1, "sent"],
      ["agent-b", 1, "reply"],
    ] as const) {
      await expect(
        readMessage(root, source, agent, attempt, side),
      ).rejects.toMatchObject({ status: 404 });
    }
  });

  it("refuses a recorded name that leaves messages/", async () => {
    const source = snapshot(
      log(
        dispatched(1),
        exited(1, { file: "../run.json", excerpt: "", chars: 0 }),
      ),
    );
    await expect(
      readMessage(root, source, "agent-a", 1, "reply"),
    ).rejects.toMatchObject({ status: 403 });
  });
});

describe("messages view helpers", () => {
  it("filters by participant", () => {
    const { talk } = buildRunDetail(
      snapshot(
        log(
          { source: "host", type: "phase.marked", phase: "build" },
          add("card", "worker"),
          add("choice", "user"),
          dispatched(1),
          exited(1),
          set("card", "rework", { note: "Again" }),
          set("choice", "waiting-user", { note: "?" }),
        ),
      ),
    );
    expect(participants(talk)).toEqual(["worker", "user"]);
    expect(talkWith(talk, null)).toHaveLength(5);
    expect(talkWith(talk, "worker")).toHaveLength(3);
    expect(talkWith(talk, "user")).toHaveLength(1);
  });

  it("previews the first lines that say something", () => {
    expect(messageBody("# Card 1\n\nBody")).toBe("Body");
    expect(messageBody("# Only a title")).toBe("");
    expect(preview("One\n\n## Head\nTwo")).toEqual({
      text: "One\nTwo",
      cut: false,
    });
    expect(preview("1\n2\n3\n4")).toEqual({ text: "1\n2\n3", cut: true });
  });

  it("parses headings, bullets and code, also with an open fence", () => {
    expect(blocks("## H\n  - b\n\n```ts\n# x\n```\n```\nopen")).toEqual([
      { kind: "heading", text: "H", indent: 0 },
      { kind: "bullet", text: "b", indent: 2 },
      { kind: "gap" },
      { kind: "code", text: "# x" },
      { kind: "code", text: "open" },
    ]);
  });
});
