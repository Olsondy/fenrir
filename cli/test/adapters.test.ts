import { execFile } from "node:child_process";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { getAdapter } from "../src/adapters/index.js";
import { configSchema } from "../src/config/index.js";
import { scriptName } from "./helpers/platform.js";
import { liveCallTimeoutMs, liveTestTimeoutMs } from "./helpers/timing.js";

const execute = promisify(execFile);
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

describe.each(kinds)("%s adapter", (kind) => {
  const adapter = getAdapter(kind);

  it("parses recorded success output and its session id", async () => {
    const output = await fixture(kind, "success");
    expect(adapter.parseSessionId(output)).toBe(sessionId);
    expect(adapter.parseResult(0, output)).toEqual({
      ok: true,
      finalMessage: kind === "agy" ? "FENRIR_SMOKE_OK\n" : "FENRIR_SMOKE_OK",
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
    if (kind !== "agy") {
      expect(adapter.parseSessionId(`${output}\n{"type":`)).toBe(sessionId);
    }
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
  });

  it("builds agy headless and conversation flags", () => {
    const adapter = getAdapter("agy");
    expect(adapter.buildCommand("prompt")).toEqual([
      "agy",
      "--output-format",
      "json",
      "-p",
      "prompt",
    ]);
    expect(adapter.buildResume(sessionId, "fix")).toEqual([
      "agy",
      "--output-format",
      "json",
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
      expect(await adapter.version()).toBe("1.2.3");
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
      JSON.parse(await fixture("agy", "success")),
      null,
      2,
    );
    expect(getAdapter("agy").parseSessionId(output)).toBe(sessionId);
    expect(getAdapter("agy").parseResult(0, output).ok).toBe(true);
    expect(
      getAdapter("agy").parseResult(0, await fixture("agy", "failure")).ok,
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
      async function run(argv: string[]) {
        const [command, ...args] = argv;
        if (!command) throw new Error("Missing executable");
        const execution = execute(command, args, {
          timeout: liveCallTimeoutMs,
          maxBuffer: 4 * 1024 * 1024,
          encoding: "utf8",
          shell: false,
        });
        execution.child.stdin?.end();
        const { stdout } = await execution;
        const result = adapter.parseResult(0, stdout);
        expect(result.ok).toBe(true);
        expect(result.finalMessage).toMatch(/\bFENRIR_SMOKE_OK\b/);
        expect(result.finalMessage.trim().split(/\r?\n/)).toHaveLength(1);
        return stdout;
      }
      const prompt =
        "Do not use tools or modify files. Reply with only the token FENRIR_SMOKE_OK";
      const output = await run(adapter.buildCommand(prompt, opts));
      const id = adapter.parseSessionId(output);
      expect(id).toBeTruthy();
      if (!id) throw new Error("No session id in agent output");
      const resumed = await run(adapter.buildResume(id, prompt, opts));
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
