import type { AgentKind } from "../config/index.js";
import type { TokenUsage } from "../events/schema.js";

export interface AdapterOptions {
  launchArgs?: readonly string[];
  /** The role's model; the adapter adds the vendor's model flag. */
  model?: string;
  /** The reasoning effort; the adapter adds the vendor's effort flag. */
  effort?: string;
  /** Required for Codex; the caller owns the path and its parent directory. */
  outputFile?: string;
}

/** argv without the prompt (executable first; spawn with shell: false) and the exact stdin text that carries it. */
export interface AgentInvocation {
  argv: string[];
  stdin: string;
}

export interface AdapterResult {
  ok: boolean;
  finalMessage: string;
}

export type ActivityKind = "command" | "file_change" | "tool" | "message";

/** One normalized agent action or message; never reasoning text. */
export interface Activity {
  kind: ActivityKind;
  /** One line describing the action; the event writer truncates it. */
  summary: string;
  /** Optional longer text (message body, command output); truncated by the writer. */
  detail?: string;
  /** Vendor id linking the start and end of one action. */
  item?: string;
  state?: "started" | "completed" | "failed";
}

export interface ActivityParser {
  /** One complete stdout line without its newline; unrecognized lines return []. */
  parse(line: string): Activity[];
}

export interface StreamParseResult {
  activities: Activity[];
  model?: string;
  usage?: TokenUsage;
}

export interface StreamParser {
  parse(line: string): StreamParseResult;
}

export interface StreamParserOptions {
  baseline?: TokenUsage | undefined;
}

export interface Adapter {
  readonly kind: AgentKind;
  readonly command: string;
  readonly testedVersionRange: string;
  /** What the vendor denies a headless agent started with these launch args; dispatch adds it to every prompt. */
  limits?(launchArgs: readonly string[]): string | undefined;
  /** Full argv, including the executable; spawn with shell: false. */
  buildCommand(task: string, opts?: AdapterOptions): string[];
  buildResume(
    sessionId: string,
    prompt: string,
    opts?: AdapterOptions,
  ): string[];
  buildInvocation(task: string, opts?: AdapterOptions): AgentInvocation;
  buildResumeInvocation(
    sessionId: string,
    prompt: string,
    opts?: AdapterOptions,
  ): AgentInvocation;
  /** Accepts accumulated stdout, including an incomplete last JSONL record. */
  parseSessionId(stream: string): string | null;
  parseResult(exitCode: number | null, output: string): AdapterResult;
  createStreamParser(options?: StreamParserOptions): StreamParser;
  /** A fresh parser per agent attempt; parsers may buffer across lines. */
  createActivityParser(): ActivityParser;
  version(): Promise<string>;
  /** Models offered by the vendor CLI; rejects when the command fails. */
  listModels?(cwd: string): Promise<string[]>;
}
