import type { AgentKind, FenrirConfig } from "../config/index.js";
import { createAgyAdapter } from "./agy.js";
import { createClaudeAdapter } from "./claude.js";
import { createCodexAdapter } from "./codex.js";
import type { Adapter } from "./types.js";

export { createAgyAdapter } from "./agy.js";
export { createClaudeAdapter } from "./claude.js";
export { createCodexAdapter } from "./codex.js";
export type {
  Activity,
  ActivityKind,
  ActivityParser,
  Adapter,
  AdapterOptions,
  AdapterResult,
  AgentInvocation,
  StreamParseResult,
  StreamParser,
  StreamParserOptions,
} from "./types.js";

export function getAdapter(
  kind: AgentKind,
  config?: Pick<FenrirConfig, "agents">,
): Adapter {
  const command = config?.agents[kind].command;
  switch (kind) {
    case "claude":
      return createClaudeAdapter(command);
    case "codex":
      return createCodexAdapter(command);
    case "agy":
      return createAgyAdapter(command);
  }
}
