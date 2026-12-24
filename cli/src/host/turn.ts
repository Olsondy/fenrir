import { execFile, spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { getAdapter } from "../adapters/index.js";
import { events, nonEmpty, record, text } from "../adapters/shared.js";
import type { HostConfig } from "../config/index.js";
import type { TokenUsage } from "../events/schema.js";
import { resolveCommand } from "../run/command.js";
import { PROJECT_ENV, RUN_ENV } from "../run/select.js";

/** One shell command the host ran, and whether it failed or was refused. */
export interface ShellCall {
  command: string;
  failed: boolean;
}

export interface TurnResult {
  ok: boolean;
  session_id: string | null;
  /** The host's last words, or why the turn failed. */
  message: string;
  /** Commands and tools the permission rules refused. */
  denied: string[];
  calls: ShellCall[];
  /** The tools Claude Code offered. */
  tools: string[];
  permission_mode: string | null;
  model?: string;
  usage?: TokenUsage;
}

export interface TurnOptions {
  root: string;
  run: string;
  host: HostConfig;
  /** The executable, resolved against the project. */
  command: string;
  session: string | null;
  prompt: string;
  log: string;
  /** What the session already cost; Claude Code reports a session total. */
  baseline?: TokenUsage;
  onStart(pid: number): void;
  signal: AbortSignal;
}

/**
 * Variables that describe the Claude Code session fenrir was called from. A
 * host that inherited them would take itself for a part of that session.
 */
const SESSION_VARIABLES = new Set([
  "AI_AGENT",
  "CLAUDECODE",
  "CLAUDE_EFFORT",
  "CLAUDE_PID",
  "CLAUDE_CODE_CHILD_NOTES_DIR",
  "CLAUDE_CODE_CHILD_SESSION",
  "CLAUDE_CODE_ENTRYPOINT",
  "CLAUDE_CODE_EXECPATH",
  "CLAUDE_CODE_MESSAGING_SOCKET",
  "CLAUDE_CODE_MESSAGING_TOKEN",
  "CLAUDE_CODE_SESSION_ATTENDED",
  "CLAUDE_CODE_SESSION_ID",
  "CLAUDE_CODE_STARTER_READS_FOLDER_SETTINGS",
]);

export function hostEnvironment(
  root: string,
  run: string,
  env: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  return {
    ...Object.fromEntries(
      Object.entries(env).filter(
        ([name]) => !SESSION_VARIABLES.has(name.toUpperCase()),
      ),
    ),
    [RUN_ENV]: run,
    [PROJECT_ENV]: root,
  };
}

/** What a finished turn's output says: permissions, shell calls and the last words. */
export function readTurn(
  output: string,
  exitCode: number | null,
): Omit<TurnResult, "usage" | "model"> {
  const lines = events(output);
  const init = lines.find(
    (event) => event.type === "system" && event.subtype === "init",
  );
  const result = lines.filter((event) => event.type === "result").at(-1);
  const calls = new Map<string, ShellCall>();
  for (const event of lines) {
    const content = record(event.message)?.content;
    if (!Array.isArray(content)) continue;
    for (const value of content) {
      const block = record(value);
      if (event.type === "assistant" && block?.type === "tool_use") {
        const command = text(record(block.input)?.command);
        const id = text(block.id);
        // Failed until its result says otherwise.
        if (command !== undefined && id)
          calls.set(id, { command, failed: true });
      } else if (event.type === "user" && block?.type === "tool_result") {
        const call = calls.get(text(block.tool_use_id) ?? "");
        if (call) call.failed = block.is_error === true;
      }
    }
  }
  const denials = Array.isArray(result?.permission_denials)
    ? result.permission_denials
    : [];
  const denied = denials.flatMap((value) => {
    const entry = record(value);
    const input = record(entry?.tool_input);
    const name = nonEmpty(entry?.tool_name);
    const target = nonEmpty(input?.command) ?? nonEmpty(input?.file_path);
    const label = [name, target].filter(Boolean).join(": ");
    return label ? [label] : [];
  });
  const errors = Array.isArray(result?.errors)
    ? result.errors.filter((error) => typeof error === "string").join("\n")
    : "";
  const ok =
    exitCode === 0 &&
    result?.subtype === "success" &&
    result.is_error === false;
  return {
    ok,
    session_id: nonEmpty(result?.session_id) ?? null,
    message:
      nonEmpty(result?.result) ??
      (errors ||
        (ok
          ? ""
          : `Claude Code exited with ${exitCode ?? "a signal"} and no result.`)),
    denied: [...new Set(denied)],
    calls: [...calls.values()],
    tools: Array.isArray(init?.tools)
      ? init.tools.filter((tool): tool is string => typeof tool === "string")
      : [],
    permission_mode: nonEmpty(init?.permissionMode) ?? null,
  };
}

/** Ends a process and what it started. */
function killTree(pid: number): void {
  if (process.platform === "win32") {
    execFile(
      "taskkill",
      ["/PID", String(pid), "/T", "/F"],
      { windowsHide: true },
      () => {},
    );
    return;
  }
  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    // It has already ended.
  }
}

/** Runs one turn of the host to its end. */
export async function runTurn(options: TurnOptions): Promise<TurnResult> {
  const { host } = options;
  const adapter = getAdapter(host.kind);
  const adapterOptions = {
    launchArgs: host.launch_args,
    ...(host.model === undefined ? {} : { model: host.model }),
    ...(host.effort === undefined ? {} : { effort: host.effort }),
  };
  const invocation = options.session
    ? adapter.buildResumeInvocation(
        options.session,
        options.prompt,
        adapterOptions,
      )
    : adapter.buildInvocation(options.prompt, adapterOptions);
  const [file = "", ...args] = await resolveCommand([
    options.command,
    ...invocation.argv.slice(1),
  ]);
  const log = createWriteStream(options.log, { flags: "a", mode: 0o600 });
  // The log is for people; losing it must not end the turn.
  log.on("error", () => {});
  const parser = adapter.createStreamParser({ baseline: options.baseline });
  let model: string | undefined;
  let usage: TokenUsage | undefined;
  let stdout = "";
  let stderr = "";
  let partial = "";
  const child = spawn(file, args, {
    cwd: options.root,
    env: hostEnvironment(options.root, options.run),
    shell: false,
    windowsHide: true,
    // Its own process group on POSIX, so that stopping reaches its children.
    detached: process.platform !== "win32",
    stdio: ["pipe", "pipe", "pipe"],
  });
  const kill = () => {
    if (child.pid) killTree(child.pid);
  };
  options.signal.addEventListener("abort", kill, { once: true });
  child.stdin.on("error", () => {
    // The host exited before it read the prompt; its exit tells the rest.
  });
  child.stdin.end(invocation.stdin, "utf8");
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    log.write(chunk);
    stdout += chunk;
    const lines = `${partial}${chunk}`.split("\n");
    partial = lines.pop() ?? "";
    for (const line of lines) {
      const parsed = parser.parse(line);
      model = parsed.model ?? model;
      usage = parsed.usage ?? usage;
    }
  });
  child.stderr.on("data", (chunk: string) => {
    log.write(chunk);
    stderr += chunk;
  });
  const exitCode = await new Promise<number | null>((resolve) => {
    child.once("spawn", () => {
      if (child.pid) options.onStart(child.pid);
      if (options.signal.aborted) kill();
    });
    child.once("error", (error) => {
      stderr += error.message;
      resolve(null);
    });
    child.once("close", resolve);
    // Something the host left running may hold its output open.
    child.once("exit", (code) => {
      setTimeout(() => resolve(code), 2_000).unref();
    });
  });
  options.signal.removeEventListener("abort", kill);
  log.end();
  const result = readTurn(stdout, exitCode);
  return {
    ...result,
    message:
      result.ok || !stderr.trim()
        ? result.message
        : `${result.message}\n${stderr.trim().slice(-1000)}`.trim(),
    ...(model === undefined ? {} : { model }),
    ...(usage === undefined ? {} : { usage }),
  };
}
