import { spawn } from "node:child_process";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createAgyAdapter, parseAgyModels } from "../src/adapters/agy.js";
import {
  type AdapterOptions,
  type AgentInvocation,
  getAdapter,
} from "../src/adapters/index.js";
import { effortArgs } from "../src/adapters/shared.js";
import { configSchema } from "../src/config/index.js";
import { resolveCommand } from "../src/run/command.js";
import { scriptName } from "./helpers/platform.js";
import {
  liveCallTimeoutMs,
  liveTestTimeoutMs,
  within,
} from "./helpers/timing.js";

const kinds = ["claude", "codex", "agy"] as const;
const sessionId = "00000000-0000-4000-8000-000000000004";
const temporaryDirectories: string[] = [];

async function temporaryDirectory() {
  const directory = await mkdtemp(join(tmpdir(), "fenrir-adapter-"));
  temporaryDirectories.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function fixture(kind: string, outcome: string) {
  return readFile(
    new URL(`./fixtures/adapters/${kind}-${outcome}.txt`, import.meta.url),
    "utf8",
  );
}

describe("agy model listing", () => {
  it.each(["\n", "\r\n"])(
    "parses tab-separated ids with %j line endings",
    (eol) => {
      expect(
        parseAgyModels(
          [
            "Fetching available models...",
            "gemini-4-neon-high\tGemini Neon (High)",
            "gemini-pro-orchestrator\tOrchestrator (Carbon)",
            "gemini-4-neon-high\tDuplicate",
            " no-tab ",
            "\tEmpty",
            "  \tBlank",
            "-flag\tInvalid",
            "bad\u0000id\tInvalid",
            "bad\rid\tInvalid",
            " spaced-id \tTrimmed",
          ].join(eol),
        ),
      ).toEqual(["gemini-4-neon-high", "gemini-pro-orchestrator", "spaced-id"]);
    },
  );

  it("offers listing only on agy", () => {
    expect(getAdapter("agy").listModels).toBeTypeOf("function");
    expect(getAdapter("codex").listModels).toBeUndefined();
    expect(getAdapter("claude").listModels).toBeUndefined();
  });

  async function listing(mode: string) {
    const directory = await temporaryDirectory();
    const command = join(directory, scriptName("models wrapper; literal"));
    await writeFile(
      command,
      await readFile(new URL("./fixtures/agy-models.cjs", import.meta.url)),
    );
    await chmod(command, 0o755);
    await writeFile(join(directory, "mode"), mode);
    return { directory, adapter: createAgyAdapter(command) };
  }

  it("resolves the configured command without a shell, uses cwd and closes stdin", async () => {
    const { directory, adapter } = await listing("success");
    expect(await adapter.listModels?.(directory)).toEqual([
      "gemini-4-neon-high",
      "gemini-pro-orchestrator",
    ]);
  });

  it.each(["fail", "overflow"])("rejects a %s listing", async (mode) => {
    const { directory, adapter } = await listing(mode);
    await expect(adapter.listModels?.(directory)).rejects.toThrow(
      mode === "fail" ? "listing failed" : /maxBuffer/,
    );
  });

  it("rejects a missing executable", async () => {
    const directory = await temporaryDirectory();
    await expect(
      createAgyAdapter(join(directory, "missing")).listModels?.(directory),
    ).rejects.toThrow(/ENOENT/);
  });

  it("kills a listing after fifteen seconds even when it ignores SIGTERM", async () => {
    const { directory, adapter } = await listing("hang");
    const started = Date.now();
    await expect(adapter.listModels?.(directory)).rejects.toMatchObject({
      killed: true,
      signal: "SIGKILL",
    });
    expect(Date.now() - started).toBeGreaterThanOrEqual(within(0.5));
    expect(Date.now() - started).toBeLessThan(within(0.9));
    const pid = Number(await readFile(join(directory, "pid"), "utf8"));
    expect(() => process.kill(pid, 0)).toThrow();
  });
});

describe.each(kinds)("%s adapter", (kind) => {
  const adapter = getAdapter(kind);

  it("parses recorded success output and its session id", async () => {
    const output = await fixture(kind, "success");
    expect(adapter.parseSessionId(output)).toBe(sessionId);
    expect(adapter.parseResult(0, output)).toEqual({
      ok: true,
      finalMessage: kind === "agy" ? "Smoke Project\n" : "FENRIR_SMOKE_OK",
    });
    expect(adapter.parseResult(1, output).ok).toBe(false);
    expect(adapter.parseResult(null, output).ok).toBe(false);
  });

  it("parses recorded failure output", async () => {
    const output = await fixture(kind, "failure");
    const result = adapter.parseResult(1, output);
    expect(result.ok).toBe(false);
    expect(result.finalMessage).not.toBe("");
    expect(adapter.parseResult(0, output).ok).toBe(false);
  });

  it("fails closed for missing, malformed and incomplete output", () => {
    for (const output of [
      "",
      "not json",
      "null",
      "[]",
      "{}",
      '{"type":',
      '{"type":"result","is_error":false}',
    ]) {
      expect(adapter.parseResult(0, output).ok).toBe(false);
      expect(adapter.parseSessionId(output)).toBeNull();
    }
  });

  it("accepts fragmented logs once their session record is complete", async () => {
    const output = await fixture(kind, "success");
    expect(adapter.parseSessionId(output.slice(0, 10))).toBeNull();
    expect(adapter.parseSessionId(`CLI notice\n${output}`)).toBe(sessionId);
    expect(adapter.parseSessionId(`${output}\n{"type":`)).toBe(sessionId);
  });

  it("preserves explicit args and prompt as single argv entries", () => {
    const launchArgs = [
      "--model",
      "model with spaces",
      "--custom=literal;$(touch ignored)",
    ];
    const opts = { launchArgs, outputFile: "/tmp/example run/final.txt" };
    const prompt = "--literal prompt 'quotes'\n$(touch ignored);";
    for (const argv of [
      adapter.buildCommand(prompt, opts),
      adapter.buildResume(sessionId, prompt, opts),
    ]) {
      expect(argv[0]).toBe(kind);
      expect(argv.slice(1, 4)).toEqual(launchArgs);
      expect(argv.at(-1)).toBe(prompt);
      expect(argv.filter((arg) => arg === prompt)).toHaveLength(1);
      expect(argv).not.toContain("--yolo");
      expect(argv).not.toContain("--dangerously-skip-permissions");
      expect(argv).not.toContain("--dangerously-bypass-approvals-and-sandbox");
      expect(argv).not.toContain("--sandbox");
    }
    expect(launchArgs).toHaveLength(3);
  });

  it("rejects empty or option-like resume ids", () => {
    for (const id of ["", "  ", "--last"]) {
      expect(() =>
        adapter.buildResume(id, "prompt", { outputFile: "final.txt" }),
      ).toThrow("session id");
      expect(() =>
        adapter.buildResumeInvocation(id, "prompt", {
          outputFile: "final.txt",
        }),
      ).toThrow("session id");
    }
  });

  it.each(["short", "long"])(
    "carries a %s prompt on stdin and preserves fresh and resumed argv positions",
    (size) => {
      const prompt =
        "--literal 'single' \"double\" `backtick`\nnext line" +
        (size === "long" ? "x".repeat(50_000) : "");
      const opts = {
        launchArgs: ["--custom", "value with spaces"],
        model: "model-x",
        outputFile: "final message.txt",
      };
      const pairs = [
        [
          adapter.buildInvocation(prompt, opts),
          adapter.buildCommand(prompt, opts),
        ],
        [
          adapter.buildResumeInvocation(sessionId, prompt, opts),
          adapter.buildResume(sessionId, prompt, opts),
        ],
      ] as const;
      for (const [invocation, legacy] of pairs) {
        const expected =
          kind === "codex"
            ? [...legacy.slice(0, -1), "-"]
            : kind === "claude"
              ? legacy.slice(0, -2)
              : [...legacy.slice(0, -2), "--input-format", "stream-json"];
        expect(invocation.argv).toEqual(expected);
        expect(invocation.argv).not.toContain(prompt);
        expect(invocation.argv.slice(1, 3)).toEqual(opts.launchArgs);
        if (kind === "agy") {
          expect(invocation.argv).not.toContain("-p");
          expect(invocation.stdin).toBe(
            JSON.stringify({ event: "user", message: { content: prompt } }) +
              "\n",
          );
          expect(JSON.parse(invocation.stdin)).toEqual({
            event: "user",
            message: { content: prompt },
          });
          expect(invocation.stdin.split("\n")).toHaveLength(2);
          expect(invocation.stdin.endsWith("\n")).toBe(true);
        } else {
          expect(invocation.stdin).toBe(prompt);
        }
      }
    },
  );

  it("ignores malformed and unrecognized activity lines without throwing", () => {
    const parser = adapter.createActivityParser();
    for (const line of [
      "",
      " \r",
      "not json",
      "null",
      "[]",
      "{}",
      '{"type":',
      '{"event":"step_update","step_update":',
      '{"type":"assistant","message":{"content":[null,{},42]}}',
      '{"type":"item.updated","item":{"type":"command_execution"}}',
    ]) {
      expect(parser.parse(line)).toEqual([]);
    }
  });
});

// Shapes a vendor CLI prints for a successful turn whose final text is empty.
const emptyTurns = {
  claude: {
    plain: '{"type":"result","subtype":"success","is_error":false,"result":""}',
    denied:
      '{"type":"result","subtype":"success","is_error":false,"result":"","permission_denials":[{"tool_name":"Bash","tool_use_id":"t1","tool_input":{}}]}',
  },
  codex: {
    plain:
      '{"type":"item.completed","item":{"type":"agent_message","text":""}}\n{"type":"turn.completed"}',
    denied: null,
  },
  agy: {
    plain: '{"status":"SUCCESS","response":""}',
    denied:
      '{"status":"SUCCESS","response":"","denied_actions":[{"action":"command","display_name":"Bash"}]}',
  },
} satisfies Record<
  (typeof kinds)[number],
  { plain: string; denied: string | null }
>;

describe.each(kinds)("%s adapter with an empty final message", (kind) => {
  const adapter = getAdapter(kind);

  it("never reports success and explains why", () => {
    const result = adapter.parseResult(0, emptyTurns[kind].plain);
    expect(result.ok).toBe(false);
    expect(result.finalMessage).toContain("empty response");
  });

  it("treats a whitespace-only final message as empty", () => {
    // Every vendor's empty shape, with the empty text replaced by whitespace.
    const output = emptyTurns[kind].plain.replace(
      /("(?:result|response|text)":)""/,
      '$1"  \\n"',
    );
    expect(output).not.toBe(emptyTurns[kind].plain);
    const result = adapter.parseResult(0, output);
    expect(result.ok).toBe(false);
    expect(result.finalMessage).toContain("empty response");
  });

  it("writes a diagnostic when a successful exit printed nothing", () => {
    const result = adapter.parseResult(0, "");
    expect(result.ok).toBe(false);
    expect(result.finalMessage).toContain("empty response");
  });

  it.skipIf(emptyTurns[kind].denied === null)(
    "names the tools headless mode denied",
    () => {
      const result = adapter.parseResult(0, emptyTurns[kind].denied ?? "");
      expect(result.ok).toBe(false);
      expect(result.finalMessage).toContain("denied: Bash");
    },
  );
});

describe("command contracts", () => {
  it("builds Claude headless and resume flags", () => {
    const adapter = getAdapter("claude");
    expect(adapter.buildCommand("prompt")).toEqual([
      "claude",
      "-p",
      "--verbose",
      "--output-format",
      "stream-json",
      "--",
      "prompt",
    ]);
    expect(adapter.buildResume(sessionId, "fix")).toEqual([
      "claude",
      "-p",
      "--verbose",
      "--output-format",
      "stream-json",
      "--resume",
      sessionId,
      "--",
      "fix",
    ]);
  });

  it("places Codex global launch args before exec so they also work on resume", () => {
    const adapter = getAdapter("codex");
    const opts = {
      launchArgs: ["--sandbox", "workspace-write"],
      outputFile: "final.txt",
    };
    expect(adapter.buildCommand("prompt", opts)).toEqual([
      "codex",
      "--sandbox",
      "workspace-write",
      "-c",
      "check_for_update_on_startup=false",
      "exec",
      "--json",
      "-o",
      "final.txt",
      "--",
      "prompt",
    ]);
    expect(adapter.buildResume(sessionId, "fix", opts)).toEqual([
      "codex",
      "--sandbox",
      "workspace-write",
      "-c",
      "check_for_update_on_startup=false",
      "exec",
      "resume",
      sessionId,
      "--json",
      "-o",
      "final.txt",
      "--",
      "fix",
    ]);
    expect(() => adapter.buildCommand("prompt")).toThrow("opts.outputFile");
    expect(() => adapter.buildInvocation("prompt")).toThrow("opts.outputFile");
    expect(() => adapter.buildResumeInvocation(sessionId, "prompt")).toThrow(
      "opts.outputFile",
    );
  });

  it("builds agy headless and conversation flags", () => {
    const adapter = getAdapter("agy");
    expect(adapter.buildCommand("prompt")).toEqual([
      "agy",
      "--output-format",
      "stream-json",
      "-p",
      "prompt",
    ]);
    expect(adapter.buildResume(sessionId, "fix")).toEqual([
      "agy",
      "--output-format",
      "stream-json",
      "--conversation",
      sessionId,
      "-p",
      "fix",
    ]);
  });

  it.each(kinds)(
    "uses the configured %s executable for commands and version probing without a shell",
    async (kind) => {
      const directory = await temporaryDirectory();
      const command = join(directory, scriptName("vendor wrapper; literal"));
      await writeFile(
        command,
        '#!/usr/bin/env node\nconst args = process.argv.slice(2);\nif (args.length !== 1 || args[0] !== "--version") process.exit(1);\nconsole.log("vendor-cli 1.2.3");\n',
      );
      await chmod(command, 0o755);
      const config = configSchema.parse({
        roles: { worker: { instructions: "worker.md", kind } },
        plan_partner: "worker",
        review: { role: "worker", max_cycles: 2 },
        agents: { [kind]: { command } },
      });
      const adapter = getAdapter(kind, config);
      expect(adapter.command).toBe(command);
      expect(
        adapter.buildCommand("prompt", { outputFile: "final.txt" })[0],
      ).toBe(command);
      expect(
        adapter.buildResume(sessionId, "fix", { outputFile: "final.txt" })[0],
      ).toBe(command);
      expect(
        adapter.buildInvocation("prompt", { outputFile: "final.txt" }).argv[0],
      ).toBe(command);
      expect(
        adapter.buildResumeInvocation(sessionId, "fix", {
          outputFile: "final.txt",
        }).argv[0],
      ).toBe(command);
      expect(await adapter.version()).toBe("1.2.3");
    },
  );
});

describe("Codex reconnect recovery", () => {
  const codex = getAdapter("codex");
  const started = { type: "turn.started" };
  const completed = { type: "turn.completed" };
  const message = {
    type: "item.completed",
    item: { type: "agent_message", text: "Done" },
  };
  const interim = {
    type: "item.completed",
    item: { type: "agent_message", text: "Working" },
  };
  const reconnects = [
    { type: "error", message: "Retry one" },
    { type: "error", message: "Retry two" },
  ];
  const lastError = { type: "error", message: "Link closed" };
  const failed = {
    type: "turn.failed",
    error: { message: "Request failed" },
  };
  const stream = (events: object[]) =>
    events.map((event) => JSON.stringify(event)).join("\n");

  it.each([0, 1, null])(
    "judges a completed reconnected turn with exit %s by its final message",
    (exitCode) => {
      const output = stream([started, ...reconnects, message, completed]);
      const expected = { ok: exitCode === 0, finalMessage: "Done" };
      expect(codex.parseResult(exitCode, output)).toEqual(expected);
      expect(codex.parseResult(exitCode, output)).toEqual(expected);
    },
  );

  it.each([undefined, "", " \n"])(
    "reports an empty completed response after reconnecting with text %j",
    (text) => {
      const output = stream([
        started,
        ...reconnects,
        ...(text === undefined
          ? []
          : [{ ...message, item: { ...message.item, text } }]),
        completed,
      ]);
      expect(codex.parseResult(0, output)).toEqual({
        ok: false,
        finalMessage: "codex returned an empty response.",
      });
    },
  );

  it.each([
    {
      name: "turn failure",
      ending: [lastError, failed],
      reason: "Request failed",
    },
    { name: "interrupted stream", ending: [lastError], reason: "Link closed" },
    {
      name: "failure without a message",
      ending: [lastError, { type: "turn.failed" }],
      reason: "Link closed",
    },
    {
      name: "unreadable later errors",
      ending: [
        lastError,
        { type: "error", message: " \n" },
        { type: "turn.failed", error: {} },
      ],
      reason: "Link closed",
    },
    {
      name: "completion after failure",
      ending: [lastError, failed, completed],
      reason: "Request failed",
    },
    {
      name: "unreadable repeated failure",
      ending: [failed, { type: "turn.failed", error: {} }, completed],
      reason: "Request failed",
    },
    {
      name: "error after completion",
      ending: [completed, lastError],
      reason: "Link closed",
    },
    {
      name: "nested error message",
      ending: [{ type: "error", error: { message: "Nested cause" } }],
      reason: "Nested cause",
    },
  ])(
    "reports the reason for $name over an interim reply",
    ({ ending, reason }) => {
      expect(
        codex.parseResult(
          0,
          stream([started, ...reconnects, interim, ...ending]),
        ),
      ).toEqual({ ok: false, finalMessage: reason });
    },
  );

  it("accepts completion after a later error and ignores malformed lines", () => {
    const output = stream([
      started,
      ...reconnects,
      interim,
      completed,
      lastError,
      message,
      completed,
    ]);
    expect(codex.parseResult(0, `notice\n${output}\n{"type":`)).toEqual({
      ok: true,
      finalMessage: "Done",
    });
  });

  it.each([
    {
      first: [message, completed],
      last: [interim, lastError, failed],
      ok: false,
      finalMessage: "Request failed",
    },
    {
      first: [...reconnects, interim, lastError, failed],
      last: [message, completed],
      ok: true,
      finalMessage: "Done",
    },
    {
      first: [lastError, failed],
      last: [interim],
      ok: false,
      finalMessage: "Working",
    },
    {
      first: [message, completed],
      last: [],
      ok: false,
      finalMessage: "codex returned an empty response.",
    },
  ])(
    "resets all state for the last turn: $finalMessage",
    ({ first, last, ok, finalMessage }) => {
      expect(
        codex.parseResult(0, stream([started, ...first, started, ...last])),
      ).toEqual({ ok, finalMessage });
    },
  );

  it("keeps item errors as activities without failing the turn", () => {
    const warning = {
      type: "item.completed",
      item: { type: "error", message: "Tool warning" },
    };
    expect(
      codex.parseResult(0, stream([started, warning, message, completed])),
    ).toEqual({ ok: true, finalMessage: "Done" });
    expect(codex.createActivityParser().parse(JSON.stringify(warning))).toEqual(
      [{ kind: "message", summary: "Tool warning", state: "failed" }],
    );
  });

  it("reports each reconnect as a single-line activity in both parsers", () => {
    const activityParser = codex.createActivityParser();
    const streamParser = codex.createStreamParser();
    for (const event of [
      ...reconnects,
      { type: "error", message: "Link\r\npaused\nagain" },
    ]) {
      const line = JSON.stringify(event);
      const expected = [
        {
          kind: "message",
          summary: event.message.replace(/[\r\n]+/g, " "),
          state: "failed",
        },
      ];
      expect(activityParser.parse(line)).toEqual(expected);
      expect(streamParser.parse(line)).toEqual({ activities: expected });
    }
  });

  it.each([
    { error: { message: "Nested\ncause" } },
    { error: "String\ncause" },
    { error: { message: " \n" }, message: { message: "Fallback\ncause" } },
    { error: { message: "First\ncause" }, message: "Other cause" },
  ])("reads top-level error messages consistently: %j", (fields) => {
    const line = JSON.stringify({ type: "error", ...fields });
    const result = codex.parseResult(0, line);
    const expected = [
      {
        kind: "message",
        summary: result.finalMessage.replace(/[\r\n]+/g, " "),
        state: "failed",
      },
    ];
    expect(result.ok).toBe(false);
    expect(codex.createActivityParser().parse(line)).toEqual(expected);
    expect(codex.createStreamParser().parse(line)).toEqual({
      activities: expected,
    });
  });

  it.each([
    { type: "error" },
    { type: "error", message: " \n" },
    { type: "error", error: {}, message: 42 },
    failed,
  ])(
    "emits no activity for an unreadable error or turn failure: %j",
    (event) => {
      const line = JSON.stringify(event);
      expect(codex.createActivityParser().parse(line)).toEqual([]);
      expect(codex.createStreamParser().parse(line)).toEqual({
        activities: [],
      });
    },
  );
});

describe("terminal event validation", () => {
  const codex = getAdapter("codex");

  it("requires a completed Codex turn and ignores recoverable item errors", async () => {
    const output = await fixture("codex", "success");
    expect(
      codex.parseResult(
        0,
        output.replace(/\{"type":"turn.completed"[^\n]*\n?/, ""),
      ).ok,
    ).toBe(false);
    const failure = `${output}\n${JSON.stringify({ type: "turn.failed", error: { message: "Request failed" } })}`;
    expect(codex.parseResult(0, failure).ok).toBe(false);
    expect(
      codex.parseResult(
        0,
        '{"type":"turn.failed","error":{"message":"Request failed"}}',
      ),
    ).toEqual({ ok: false, finalMessage: "Request failed" });
  });

  it("uses the last Codex turn and latest assistant message", () => {
    const output = [
      { type: "turn.started" },
      {
        type: "item.completed",
        item: { type: "agent_message", text: "Old answer" },
      },
      { type: "turn.completed" },
      { type: "turn.started" },
      {
        type: "item.completed",
        item: { type: "agent_message", text: "Working" },
      },
      {
        type: "item.completed",
        item: { type: "agent_message", text: "Final answer" },
      },
      { type: "turn.completed" },
    ]
      .map((event) => JSON.stringify(event))
      .join("\n");
    expect(codex.parseResult(0, output)).toEqual({
      ok: true,
      finalMessage: "Final answer",
    });
    expect(codex.parseResult(0, `${output}\n{"type":"turn.started"}`).ok).toBe(
      false,
    );
  });

  it("accepts pretty printed agy JSON and rejects an error even with exit 0", async () => {
    const output = JSON.stringify(
      JSON.parse(await fixture("agy-json", "success")),
      null,
      2,
    );
    expect(getAdapter("agy").parseSessionId(output)).toBe(sessionId);
    expect(getAdapter("agy").parseResult(0, output).ok).toBe(true);
    expect(
      getAdapter("agy").parseResult(0, await fixture("agy-json", "failure")).ok,
    ).toBe(false);
  });

  it("reports an actionable failure for a missing executable", async () => {
    const config = configSchema.parse({
      roles: { worker: { instructions: "worker.md", kind: "agy" } },
      plan_partner: "worker",
      review: { role: "worker", max_cycles: 1 },
      agents: { agy: { command: "/missing-fenrir-executable" } },
    });
    await expect(getAdapter("agy", config).version()).rejects.toThrow(
      "/missing-fenrir-executable",
    );
  });
});

describe.skipIf(
  process.env.FENRIR_LIVE_SMOKE !== "1" || Boolean(process.env.CI),
)("live adapter smoke", () => {
  it.each(kinds)(
    "runs and resumes %s with a session id and final message",
    async (kind) => {
      const directory = await temporaryDirectory();
      const adapter = getAdapter(kind);
      const opts = { outputFile: join(directory, "final.txt") };
      const version = await adapter.version();
      console.info(
        `${kind}: ${version} (tested range ${adapter.testedVersionRange})`,
      );
      async function run({ argv, stdin }: AgentInvocation) {
        // Through fenrir's resolver, as dispatch does: on Windows vendor CLIs
        // are often npm `.cmd` wrappers that cannot be spawned directly.
        const [command, ...args] = await resolveCommand(argv);
        if (!command) throw new Error("Missing executable");
        const stdout = await new Promise<string>((resolve, reject) => {
          const child = spawn(command, args, {
            timeout: liveCallTimeoutMs,
            shell: false,
            windowsHide: true,
          });
          let output = "";
          let errors = "";
          child.stdout.setEncoding("utf8");
          child.stderr.setEncoding("utf8");
          child.stdout.on("data", (chunk: string) => {
            output += chunk;
          });
          child.stderr.on("data", (chunk: string) => {
            errors += chunk;
          });
          child.on("error", reject);
          child.stdin.on("error", reject);
          child.on("close", (code, signal) => {
            if (code === 0) resolve(output);
            else
              reject(new Error(`Agent exited ${code} (${signal}): ${errors}`));
          });
          child.stdin.end(stdin);
        });
        const parser = adapter.createActivityParser();
        expect(
          stdout.split(/\r?\n/).flatMap((line) => parser.parse(line)).length,
        ).toBeGreaterThan(0);
        const result = adapter.parseResult(0, stdout);
        expect(result.ok).toBe(true);
        expect(result.finalMessage).toMatch(/\bFENRIR_SMOKE_OK\b/);
        expect(result.finalMessage.trim().split(/\r?\n/)).toHaveLength(1);
        return stdout;
      }
      const prompt =
        "Do not use tools or modify files. Reply with only the token FENRIR_SMOKE_OK. Ignore the filler below.\n" +
        "Filler to ignore.\n".repeat(3_000);
      const output = await run(adapter.buildInvocation(prompt, opts));
      const id = adapter.parseSessionId(output);
      expect(id).toBeTruthy();
      if (!id) throw new Error("No session id in agent output");
      const resumed = await run(
        adapter.buildResumeInvocation(id, prompt, opts),
      );
      expect(adapter.parseSessionId(resumed)).toBe(id);
      if (kind === "codex") {
        expect((await readFile(opts.outputFile, "utf8")).trim()).toBe(
          adapter.parseResult(0, resumed).finalMessage.trim(),
        );
      }
    },
    liveTestTimeoutMs,
  );
});

describe("activity state", () => {
  it("reports a failed Codex file change as failed", () => {
    const parser = getAdapter("codex").createActivityParser();
    const line = JSON.stringify({
      type: "item.completed",
      item: {
        id: "item_9",
        type: "file_change",
        changes: [{ path: "a.ts", kind: "update" }],
        status: "failed",
      },
    });
    expect(parser.parse(line)).toEqual([
      {
        kind: "file_change",
        summary: "update a.ts",
        state: "failed",
        item: "item_9",
      },
    ]);
  });
});

describe("recorded activities", () => {
  it("parses recorded codex activities in order", async () => {
    const parser = getAdapter("codex").createActivityParser();
    const output = await fixture("codex", "activity");
    expect(output.split(/\r?\n/).flatMap((line) => parser.parse(line))).toEqual(
      [
        {
          kind: "message",
          summary: "我会先检查 Git 状态，再创建 `note.txt`。",
          detail: "我会先检查 Git 状态，再创建 `note.txt`。",
          item: "item_0",
        },
        {
          kind: "command",
          summary:
            "\"C:\\\\Program Files\\\\PowerShell\\\\7\\\\pwsh.exe\" -Command 'git status --short'",
          state: "started",
          item: "item_1",
        },
        {
          kind: "command",
          summary:
            "exit -1: \"C:\\\\Program Files\\\\PowerShell\\\\7\\\\pwsh.exe\" -Command 'git status --short'",
          state: "failed",
          detail:
            "Failed to create unified exec process: orchestrator_helper_exit_nonzero: setup helper exited with status Some(1)",
          item: "item_1",
        },
        {
          kind: "command",
          summary:
            "\"C:\\\\Program Files\\\\PowerShell\\\\7\\\\pwsh.exe\" -NoProfile -Command 'git status --short'",
          state: "started",
          item: "item_2",
        },
        {
          kind: "command",
          summary:
            "exit -1: \"C:\\\\Program Files\\\\PowerShell\\\\7\\\\pwsh.exe\" -NoProfile -Command 'git status --short'",
          state: "failed",
          detail:
            "Failed to create unified exec process: orchestrator_helper_exit_nonzero: setup helper exited with status Some(1)",
          item: "item_2",
        },
        {
          kind: "tool",
          summary: "node_repl.js — 检查状态并创建文件",
          state: "started",
          item: "item_3",
        },
        {
          kind: "tool",
          summary: "node_repl.js — 检查状态并创建文件",
          state: "completed",
          item: "item_3",
        },
        {
          kind: "message",
          summary: "DONE",
          detail: "DONE",
          item: "item_4",
        },
      ],
    );
  });
  it("parses recorded claude activities in order", async () => {
    const parser = getAdapter("claude").createActivityParser();
    const output = await fixture("claude", "activity");
    expect(output.split(/\r?\n/).flatMap((line) => parser.parse(line))).toEqual(
      [
        {
          kind: "tool",
          summary: "Read C:\\work\\example\\README.md",
          item: "toolu_01E3MG4H7GJPcSj1HgcvUMDj",
          state: "started",
        },
        {
          kind: "tool",
          summary: "result",
          item: "toolu_01E3MG4H7GJPcSj1HgcvUMDj",
          state: "completed",
        },
        {
          kind: "command",
          summary: "git status --short",
          item: "toolu_01EMNLm8BiBsTtvARYo5g1wi",
          state: "started",
        },
        {
          kind: "tool",
          summary: "result",
          item: "toolu_01EMNLm8BiBsTtvARYo5g1wi",
          state: "completed",
        },
        {
          kind: "message",
          summary: "Smoke Project",
          detail: "Smoke Project",
        },
      ],
    );
  });
  it("parses agy success activities in order", async () => {
    const parser = getAdapter("agy").createActivityParser();
    const output = await fixture("agy", "success");
    expect(output.split(/\r?\n/).flatMap((line) => parser.parse(line))).toEqual(
      [
        {
          kind: "tool",
          summary: "read_file C:\\work\\example\\README.md",
          state: "started",
          item: "2",
        },
        {
          kind: "tool",
          summary: "read_file C:\\work\\example\\README.md",
          state: "completed",
          item: "2",
          detail: "3 lines, 33 bytes",
        },
        {
          kind: "message",
          summary: "Smoke Project",
          detail: "Smoke Project\n",
          item: "3",
        },
      ],
    );
  });
  it("parses agy command activities in order", async () => {
    const parser = getAdapter("agy").createActivityParser();
    const output = await fixture("agy", "command");
    expect(output.split(/\r?\n/).flatMap((line) => parser.parse(line))).toEqual(
      [
        {
          kind: "command",
          summary: "git status",
          state: "started",
          item: "2",
        },
        {
          kind: "command",
          summary: "git status",
          state: "completed",
          item: "2",
          detail:
            'Created At: 2026-12-03T21:07:25+08:00\nCompleted At: 2026-12-03T21:07:27+08:00\nCommand exited with code 0.\n\nCommand output:\nOn branch master\n\nNo commits yet\n\nUntracked files:\n  (use "git add <file>..." to include in what will be committed)\n\tREADME.md\n\tagy-denied.err\n\tagy-denied.txt\n\tagy-denied2.txt\n\tagy-fail.err\n\tagy-fail.txt\n\tagy-stream.err\n\tagy-stream.txt\n\nnothing added to commit but untracked files present (use "git add" to track)\n',
        },
        {
          kind: "message",
          summary: "`git status` 的输出结果如下：",
          detail:
            '`git status` 的输出结果如下：\n\n```text\nOn branch master\n\nNo commits yet\n\nUntracked files:\n  (use "git add <file>..." to include in what will be committed)\n\tREADME.md\n\tagy-denied.err\n\tagy-denied.txt\n\tagy-denied2.txt\n\tagy-fail.err\n\tagy-fail.txt\n\tagy-stream.err\n\tagy-stream.txt\n\nnothing added to commit but untracked files present (use "git add" to track)\n```\n',
          item: "3",
        },
      ],
    );
  });
  it("parses agy failure activities in order", async () => {
    const parser = getAdapter("agy").createActivityParser();
    const output = await fixture("agy", "failure");
    expect(output.split(/\r?\n/).flatMap((line) => parser.parse(line))).toEqual(
      [],
    );
  });
});

function agyStep(index: number, state: string, delta?: string) {
  return JSON.stringify({
    event: "step_update",
    step_update: {
      step_index: index,
      step_type: "agent_response",
      state,
      text_delta: delta,
    },
  });
}

describe("activity guards", () => {
  it("never emits Codex reasoning or Claude thinking blocks", () => {
    expect(
      getAdapter("codex")
        .createActivityParser()
        .parse(
          JSON.stringify({
            type: "item.completed",
            item: { type: "reasoning", text: "private reasoning" },
          }),
        ),
    ).toEqual([]);
    expect(
      getAdapter("claude")
        .createActivityParser()
        .parse(
          JSON.stringify({
            type: "assistant",
            message: {
              content: [
                { type: "thinking", thinking: "private thinking" },
                { type: "redacted_thinking", data: "private data" },
              ],
            },
          }),
        ),
    ).toEqual([]);
  });

  it.each(kinds)(
    "keeps %s message summaries on one line and accepts trailing CR",
    (kind) => {
      const parser = getAdapter(kind).createActivityParser();
      const detail = "\n  First line\r\nSecond line\n";
      const event =
        kind === "codex"
          ? {
              type: "item.completed",
              item: { type: "agent_message", text: detail },
            }
          : kind === "claude"
            ? {
                type: "assistant",
                message: { content: [{ type: "text", text: detail }] },
              }
            : {
                event: "step_update",
                step_update: {
                  step_index: 0,
                  step_type: "agent_response",
                  state: "DONE",
                  text_delta: detail,
                },
              };
      expect(parser.parse(`${JSON.stringify(event)}\r`)).toEqual([
        {
          kind: "message",
          summary: "First line",
          detail,
          ...(kind === "agy" ? { item: "0" } : {}),
        },
      ]);
    },
  );

  it("parses the Codex 0.173.0 file-change shape", () => {
    const line =
      '{"type":"item.completed","item":{"id":"item_12","type":"file_change","changes":[{"path":"C:\\\\work\\\\example\\\\cli\\\\test\\\\a.test.ts","kind":"add"},{"path":"C:\\\\work\\\\example\\\\cli\\\\vitest.config.ts","kind":"update"}],"status":"completed"}}';
    expect(getAdapter("codex").createActivityParser().parse(line)).toEqual([
      {
        kind: "file_change",
        summary:
          "add C:\\work\\example\\cli\\test\\a.test.ts, update C:\\work\\example\\cli\\vitest.config.ts",
        state: "completed",
        item: "item_12",
      },
    ]);
  });

  it("handles Codex command exit codes, tool failures and titles", () => {
    const parser = getAdapter("codex").createActivityParser();
    const parse = (item: object, type = "item.completed") =>
      parser.parse(JSON.stringify({ type, item }));
    expect(
      parse({
        type: "command_execution",
        command: "first\nsecond",
        exit_code: null,
        aggregated_output: "",
      }),
    ).toEqual([
      { kind: "command", summary: "exit ?: first second", state: "failed" },
    ]);
    expect(
      parse({
        type: "command_execution",
        command: "ok",
        exit_code: 0,
        aggregated_output: "line 1\nline 2",
      }),
    ).toEqual([
      {
        kind: "command",
        summary: "exit 0: ok",
        state: "completed",
        detail: "line 1\nline 2",
      },
    ]);
    expect(
      parse({
        type: "mcp_tool_call",
        server: "server",
        tool: "tool",
        title: "Title\nnext",
        error: {},
      }),
    ).toEqual([
      { kind: "tool", summary: "server.tool — Title next", state: "failed" },
    ]);
    expect(
      parse({
        type: "mcp_tool_call",
        server: "server",
        tool: "tool",
        status: "failed",
      }),
    ).toEqual([{ kind: "tool", summary: "server.tool", state: "failed" }]);
    for (const [type, state] of [
      ["item.started", "started"],
      ["item.completed", "completed"],
    ]) {
      expect(parse({ type: "web_search", query: "some\nquery" }, type)).toEqual(
        [{ kind: "tool", summary: "web_search some query", state }],
      );
    }
    expect(parse({ type: "web_search", status: "failed" })).toEqual([
      { kind: "tool", summary: "web_search", state: "failed" },
    ]);
    expect(parse({ type: "error", message: "bad\nrequest" })).toEqual([
      { kind: "message", summary: "bad request", state: "failed" },
    ]);
  });

  it("classifies Claude tool blocks in order and reports failed results", () => {
    const parser = getAdapter("claude").createActivityParser();
    const content = [
      {
        type: "tool_use",
        id: "bash",
        name: "Bash",
        input: { command: "a\nb" },
      },
      ...["Edit", "Write", "MultiEdit"].map((name) => ({
        type: "tool_use",
        id: name,
        name,
        input: { file_path: "file.ts" },
      })),
      {
        type: "tool_use",
        id: "notebook",
        name: "NotebookEdit",
        input: { notebook_path: "book.ipynb" },
      },
      {
        type: "tool_use",
        id: "search",
        name: "Search",
        input: { path: 5, pattern: "a\nb", query: "ignored" },
      },
      { type: "tool_use", id: "bare", name: "Other", input: {} },
      { type: "text", text: "  " },
    ];
    expect(
      parser.parse(JSON.stringify({ type: "assistant", message: { content } })),
    ).toEqual([
      { kind: "command", summary: "a b", state: "started", item: "bash" },
      ...["Edit", "Write", "MultiEdit"].map((name) => ({
        kind: "file_change",
        summary: `${name} file.ts`,
        state: "started",
        item: name,
      })),
      {
        kind: "file_change",
        summary: "NotebookEdit book.ipynb",
        state: "started",
        item: "notebook",
      },
      { kind: "tool", summary: "Search a b", state: "started", item: "search" },
      { kind: "tool", summary: "Other", state: "started", item: "bare" },
    ]);
    expect(
      parser.parse(
        JSON.stringify({
          type: "user",
          message: {
            content: [
              { type: "tool_result", tool_use_id: "bash", is_error: true },
            ],
          },
        }),
      ),
    ).toEqual([
      { kind: "tool", summary: "result", state: "failed", item: "bash" },
    ]);
  });

  it("buffers interleaved agy responses separately and drops completed buffers", () => {
    const parser = getAdapter("agy").createActivityParser();
    expect(parser.parse(agyStep(1, "ACTIVE", "First"))).toEqual([]);
    expect(parser.parse(agyStep(2, "ACTIVE", "Second"))).toEqual([]);
    expect(parser.parse(agyStep(1, "DONE", "\nbody"))).toEqual([
      { kind: "message", summary: "First", detail: "First\nbody", item: "1" },
    ]);
    expect(parser.parse(agyStep(2, "DONE", " end"))).toEqual([
      {
        kind: "message",
        summary: "Second end",
        detail: "Second end",
        item: "2",
      },
    ]);
    expect(parser.parse(agyStep(1, "DONE"))).toEqual([]);
    expect(parser.parse(agyStep(3, "DONE", " \n"))).toEqual([]);
  });

  it.each(kinds)("creates independent %s parsers", (kind) => {
    const adapter = getAdapter(kind);
    const first = adapter.createActivityParser();
    const second = adapter.createActivityParser();
    expect(first).not.toBe(second);
    if (kind !== "agy") return;
    expect(first.parse(agyStep(1, "ACTIVE", "private to first"))).toEqual([]);
    expect(second.parse(agyStep(1, "DONE"))).toEqual([]);
    expect(first.parse(agyStep(1, "DONE"))).toEqual([
      {
        kind: "message",
        summary: "private to first",
        detail: "private to first",
        item: "1",
      },
    ]);
  });

  it("classifies agy file tools, chooses the first string path and includes failure output", () => {
    const parser = getAdapter("agy").createActivityParser();
    for (const tool_name of [
      "write_to_file",
      "replace_file_content",
      "multi_replace_file_content",
      "sed_file",
      "notebook_edit",
      "read_file",
    ]) {
      expect(
        parser.parse(
          JSON.stringify({
            event: "step_update",
            step_update: {
              step_index: 4,
              step_type: "tool",
              state: "ERROR",
              tool_name,
              tool_info: {
                parameters: {
                  TargetFile: 5,
                  AbsolutePath: "a\nb",
                  Path: "ignored",
                },
                output: "error\noutput",
              },
            },
          }),
        ),
      ).toEqual([
        {
          kind: tool_name === "read_file" ? "tool" : "file_change",
          summary: `${tool_name} a b`,
          state: "failed",
          item: "4",
          detail: "error\noutput",
        },
      ]);
    }
    expect(
      parser.parse(
        JSON.stringify({
          event: "step_update",
          step_update: {
            step_index: 5,
            step_type: "tool",
            state: "ACTIVE",
            tool_name: "sed_file",
            tool_info: { output: "ignored" },
          },
        }),
      ),
    ).toEqual([
      { kind: "file_change", summary: "sed_file", state: "started", item: "5" },
    ]);
  });
});

describe("agy streaming results", () => {
  const adapter = getAdapter("agy");

  it("parses the terminal failure and ignores empty session ids", async () => {
    const output = await fixture("agy", "failure");
    expect(adapter.parseSessionId(output)).toBeNull();
    expect(adapter.parseResult(1, output)).toEqual({
      ok: false,
      finalMessage:
        'unknown agent "no-such-agent" (no custom agents are available)',
    });
  });

  it("accepts legacy JSON recordings", async () => {
    const success = await fixture("agy-json", "success");
    expect(adapter.parseSessionId(success)).toBe(sessionId);
    expect(adapter.parseResult(0, success)).toEqual({
      ok: true,
      finalMessage: "FENRIR_SMOKE_OK\n",
    });
    expect(
      adapter.parseResult(1, await fixture("agy-json", "failure")),
    ).toEqual({
      ok: false,
      finalMessage:
        'unknown agent "fenrir-fixture-missing-agent" (no custom agents are available)',
    });
  });

  it("finds ids in init, step, result and legacy records before an incomplete tail", () => {
    for (const event of [
      { event: "init", conversation_id: sessionId },
      { event: "step_update", step_update: { conversation_id: sessionId } },
      { event: "result", result: { conversation_id: sessionId } },
      { conversation_id: sessionId },
    ]) {
      expect(
        adapter.parseSessionId(
          '{"event":"init","conversation_id":""}\n' +
            JSON.stringify(event) +
            '\n{"event":',
        ),
      ).toBe(sessionId);
    }
    expect(
      adapter.parseSessionId(
        JSON.stringify({ conversation_id: "first" }) +
          "\n" +
          JSON.stringify({ conversation_id: "second" }),
      ),
    ).toBe("first");
  });

  it("uses the last result despite later non-result records or an incomplete tail", async () => {
    const output = await fixture("agy", "success");
    const failure = JSON.stringify({
      event: "result",
      result: { status: "ERROR", error: "latest failure" },
    });
    expect(
      adapter.parseResult(
        0,
        `${output}\n${failure}\n{"event":"init"}\n{"event":`,
      ),
    ).toEqual({ ok: false, finalMessage: "latest failure" });
    expect(adapter.parseResult(1, '{"event":"init"}')).toEqual({
      ok: false,
      finalMessage: '{"event":"init"}',
    });
  });

  it("keeps empty stream results unsuccessful and names denied tools", () => {
    for (const response of ["", " \n"]) {
      const output = JSON.stringify({
        event: "result",
        result: {
          status: "SUCCESS",
          response,
          denied_actions: [{ display_name: "Bash" }],
        },
      });
      expect(adapter.parseResult(0, output).ok).toBe(false);
      expect(adapter.parseResult(0, output).finalMessage).toContain(
        "denied: Bash",
      );
    }
  });
});

describe("effortArgs", () => {
  it("omits an undefined effort", () => {
    expect(effortArgs(undefined)).toEqual([]);
  });

  it.each(["high", "none", "future-level_2"])(
    "accepts the schema-valid effort %s without translation",
    (effort) => {
      expect(effortArgs(effort)).toEqual(["--effort", effort]);
    },
  );
});

describe.each(kinds)("%s effort options", (kind) => {
  const adapter = getAdapter(kind);
  const methods = [
    "buildCommand",
    "buildResume",
    "buildInvocation",
    "buildResumeInvocation",
  ] as const;

  describe.each(methods)("%s", (method) => {
    const resumed =
      method === "buildResume" || method === "buildResumeInvocation";
    const invocation =
      method === "buildInvocation" || method === "buildResumeInvocation";
    const launchArgs = ["--custom", "value with spaces"];
    const opts = { launchArgs, outputFile: "final message.txt" };
    const prompt = "--literal prompt\nnext line";
    const modelFlag = kind === "codex" ? "-m" : "--model";
    const modelPosition = kind === "codex" ? (resumed ? 8 : 6) : 3;
    const baseline = {
      claude: [
        "claude",
        ...launchArgs,
        "-p",
        "--verbose",
        "--output-format",
        "stream-json",
        ...(resumed ? ["--resume", sessionId] : []),
        ...(invocation ? [] : ["--", prompt]),
      ],
      codex: [
        "codex",
        ...launchArgs,
        "-c",
        "check_for_update_on_startup=false",
        "exec",
        ...(resumed ? ["resume", sessionId] : []),
        "--json",
        "-o",
        "final message.txt",
        "--",
        invocation ? "-" : prompt,
      ],
      agy: [
        "agy",
        ...launchArgs,
        "--output-format",
        "stream-json",
        ...(resumed ? ["--conversation", sessionId] : []),
        ...(invocation ? ["--input-format", "stream-json"] : ["-p", prompt]),
      ],
    }[kind];

    function build(options: AdapterOptions): string[] {
      switch (method) {
        case "buildCommand":
          return adapter.buildCommand(prompt, options);
        case "buildResume":
          return adapter.buildResume(sessionId, prompt, options);
        case "buildInvocation":
          return adapter.buildInvocation(prompt, options).argv;
        case "buildResumeInvocation":
          return adapter.buildResumeInvocation(sessionId, prompt, options).argv;
      }
    }

    const modelCases = [
      { name: "without a model", options: {} },
      { name: "with a model", options: { model: "model-x" } },
    ];

    it.each(modelCases)(
      "preserves the exact argv $name when effort is absent",
      ({ options }) => {
        const expected = [...baseline];
        if ("model" in options) {
          expected.splice(modelPosition, 0, modelFlag, "model-x");
        }
        expect(build({ ...opts, ...options })).toEqual(expected);
      },
    );

    it.each(modelCases)(
      "places --effort high exactly once at the model boundary $name",
      ({ options }) => {
        const expected = [...baseline];
        const model = "model" in options ? [modelFlag, "model-x"] : [];
        expected.splice(modelPosition, 0, ...model, "--effort", "high");
        const argv = build({ ...opts, ...options, effort: "high" });
        expect(argv).toEqual(expected);
        expect(argv.filter((arg) => arg === "--effort")).toHaveLength(1);
        expect(argv.filter((arg) => arg === "high")).toHaveLength(1);
        const position = argv.indexOf("--effort");
        expect(position).toBe(modelPosition + model.length);
        if (kind === "codex") {
          expect(position).toBeGreaterThan(argv.indexOf("exec"));
          if (resumed) {
            expect(argv.slice(argv.indexOf("resume"), position)).toEqual([
              "resume",
              sessionId,
              ...model,
            ]);
          }
        } else {
          for (const marker of ["--", "-p"]) {
            const index = argv.indexOf(marker);
            if (index !== -1) expect(position).toBeLessThan(index);
          }
          if (kind === "agy" && !invocation) {
            expect(argv.slice(-2)).toEqual(["-p", prompt]);
          }
        }
      },
    );

    it.each(["-x", "", " ", " high", "HIGH", "high\n", "high level"])(
      "rejects schema-invalid effort %j before returning argv",
      (effort) => {
        expect(() => build({ ...opts, effort })).toThrow("effort");
      },
    );
  });
});

describe("model flags and stream usage", () => {
  it.each(kinds)(
    "adds the %s model flag to fresh and resumed commands",
    (kind) => {
      const adapter = getAdapter(kind);
      const opts = { model: "model-x", outputFile: "final.txt" };
      const flag = kind === "codex" ? "-m" : "--model";
      for (const argv of [
        adapter.buildCommand("prompt", opts),
        adapter.buildResume(sessionId, "prompt", opts),
      ]) {
        expect(argv[argv.indexOf(flag) + 1]).toBe("model-x");
      }
      for (const model of ["", "  ", "-bad", "  -bad"]) {
        expect(() =>
          adapter.buildCommand("prompt", { ...opts, model }),
        ).toThrow("model");
      }
    },
  );

  it("parses Codex cumulative usage minus the previous attempt", async () => {
    const parser = getAdapter("codex").createStreamParser({
      baseline: {
        input_tokens: 24149,
        cached_input_tokens: 24064,
        output_tokens: 19,
        reasoning_tokens: 12,
      },
    });
    const lines = (await fixture("codex", "usage")).trim().split("\n");
    expect(parser.parse(lines[0] ?? "").usage).toEqual({
      input_tokens: 0,
      cached_input_tokens: 0,
      output_tokens: 0,
      reasoning_tokens: 0,
    });
    expect(parser.parse(lines[1] ?? "").usage).toEqual({
      input_tokens: 24245,
      cached_input_tokens: 24064,
      output_tokens: 5,
      reasoning_tokens: 0,
    });
  });

  it("sums Agy step deltas and ignores the session result", async () => {
    const parser = getAdapter("agy").createStreamParser();
    const lines = (await fixture("agy", "usage")).trim().split("\n");
    expect(parser.parse(lines[0] ?? "").usage).toEqual({
      input_tokens: 19714,
      cached_input_tokens: 0,
      output_tokens: 682,
      reasoning_tokens: 525,
    });
    expect(parser.parse(lines[1] ?? "").usage).toEqual({
      input_tokens: 66905,
      cached_input_tokens: 19715,
      output_tokens: 862,
      reasoning_tokens: 581,
    });
    expect(parser.parse(lines[2] ?? "").usage).toBeUndefined();
  });

  it("deduplicates Claude assistant messages and reports result context", async () => {
    const parser = getAdapter("claude").createStreamParser();
    const lines = (await fixture("claude", "usage")).trim().split("\n");
    expect(parser.parse(lines[0] ?? "")).toEqual({
      activities: [],
      model: "claude-haiku-5-5",
    });
    expect(parser.parse(lines[1] ?? "").usage).toEqual({
      input_tokens: 44373,
      cached_input_tokens: 0,
      output_tokens: 4,
      context_used: 44373,
    });
    expect(parser.parse(lines[2] ?? "").usage).toBeUndefined();
    expect(parser.parse(lines[3] ?? "").usage).toEqual({
      input_tokens: 44373,
      cached_input_tokens: 0,
      output_tokens: 4,
      reasoning_tokens: 0,
      context_used: 44373,
      context_size: 1000000,
      cost: { amount: 0.0088764, currency: "USD" },
    });
  });

  it("keeps a resumed Claude attempt's own tokens and the last call's context, and reduces only the session cost", () => {
    const parser = getAdapter("claude").createStreamParser({
      baseline: {
        input_tokens: 999,
        output_tokens: 99,
        cost: { amount: 0.2, currency: "USD" },
      },
    });
    const message = (id: string, usage: Record<string, number>) =>
      JSON.stringify({
        type: "assistant",
        message: { id, model: "model-a", content: [], usage },
      });
    expect(
      parser.parse(
        message("m1", {
          input_tokens: 2,
          cache_creation_input_tokens: 100,
          output_tokens: 4,
        }),
      ),
    ).toEqual({
      activities: [],
      model: "model-a",
      usage: { input_tokens: 102, output_tokens: 4, context_used: 102 },
    });
    expect(
      parser.parse(
        message("m2", {
          input_tokens: 3,
          cache_read_input_tokens: 102,
          output_tokens: 6,
        }),
      ).usage,
    ).toEqual({
      input_tokens: 207,
      cached_input_tokens: 102,
      output_tokens: 10,
      context_used: 105,
    });
    const result = parser.parse(
      JSON.stringify({
        type: "result",
        subtype: "success",
        is_error: false,
        result: "ok",
        usage: {
          input_tokens: 5,
          cache_creation_input_tokens: 100,
          cache_read_input_tokens: 102,
          output_tokens: 10,
          output_tokens_details: { thinking_tokens: 3 },
        },
        total_cost_usd: 0.5,
        modelUsage: {
          "model-a": { contextWindow: 200000 },
          "model-b": { contextWindow: 1 },
        },
      }),
    ).usage;
    expect(result).toMatchObject({
      input_tokens: 207,
      cached_input_tokens: 102,
      output_tokens: 10,
      reasoning_tokens: 3,
      context_used: 105,
      context_size: 200000,
    });
    expect(result?.cost?.currency).toBe("USD");
    expect(result?.cost?.amount).toBeCloseTo(0.3);
  });

  it("keeps Claude's message sums when the result reports no counts", () => {
    const parser = getAdapter("claude").createStreamParser();
    parser.parse(
      JSON.stringify({
        type: "assistant",
        message: {
          id: "m1",
          content: [],
          usage: {
            input_tokens: 7,
            cache_read_input_tokens: 3,
            output_tokens: 2,
          },
        },
      }),
    );
    expect(
      parser.parse(
        JSON.stringify({
          type: "result",
          subtype: "error_during_execution",
          is_error: true,
          total_cost_usd: 0.25,
        }),
      ).usage,
    ).toEqual({
      input_tokens: 10,
      cached_input_tokens: 3,
      output_tokens: 2,
      context_used: 10,
      cost: { amount: 0.25, currency: "USD" },
    });
  });

  it("does not let an agy step without counts block the result fallback", () => {
    const parser = getAdapter("agy").createStreamParser();
    expect(
      parser.parse(
        JSON.stringify({
          event: "step_update",
          step_update: { step_index: 1, state: "DONE", usage: {} },
        }),
      ).usage,
    ).toBeUndefined();
    expect(
      parser.parse(
        JSON.stringify({
          event: "result",
          result: {
            status: "SUCCESS",
            response: "ok",
            usage: { output_tokens: 4 },
          },
        }),
      ).usage,
    ).toEqual({ output_tokens: 4 });
  });

  it("falls back to agy's conversation result minus the baseline when no step reported usage", () => {
    const parser = getAdapter("agy").createStreamParser({
      baseline: { input_tokens: 19033, output_tokens: 1240 },
    });
    expect(
      parser.parse(
        JSON.stringify({
          event: "result",
          result: {
            status: "SUCCESS",
            response: "ok",
            usage: {
              input_tokens: 246214,
              output_tokens: 32362,
              cache_read_tokens: 0,
            },
          },
        }),
      ).usage,
    ).toEqual({
      input_tokens: 227181,
      cached_input_tokens: 0,
      output_tokens: 31122,
    });
  });
});
