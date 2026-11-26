import type { AgentKind } from "../config/index.js";

export interface AdapterOptions {
  launchArgs?: readonly string[];
  /** Required for Codex; the caller owns the path and its parent directory. */
  outputFile?: string;
}

export interface AdapterResult {
  ok: boolean;
  finalMessage: string;
}

export interface Adapter {
  readonly kind: AgentKind;
  readonly command: string;
  readonly testedVersionRange: string;
  /** Full argv, including the executable; spawn with shell: false. */
  buildCommand(task: string, opts?: AdapterOptions): string[];
  buildResume(
    sessionId: string,
    prompt: string,
    opts?: AdapterOptions,
  ): string[];
  /** Accepts accumulated stdout, including an incomplete last JSONL record. */
  parseSessionId(stream: string): string | null;
  parseResult(exitCode: number | null, output: string): AdapterResult;
  version(): Promise<string>;
}
