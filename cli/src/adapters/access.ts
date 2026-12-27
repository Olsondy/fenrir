import type { AgentKind } from "../config/index.js";
import { bypassesPermissions } from "../config/schema.js";

/** The flag that lets a headless agent write files and run commands without asking (ADR 0018). */
export const FULL_ACCESS_FLAG: Record<AgentKind, string> = {
  codex: "--dangerously-bypass-approvals-and-sandbox",
  claude: "--dangerously-skip-permissions",
  agy: "--dangerously-skip-permissions",
};

/** Whether agy's launch args approve every tool; without that, headless agy denies shell commands. */
export function agySkipsPermissions(args: readonly string[]): boolean {
  let skips = false;
  for (const arg of args) {
    const match = /^--?dangerously-skip-permissions(?:=(.*))?$/.exec(arg);
    if (match) skips = !/^(?:false|f|0)$/i.test(match[1] ?? "true");
  }
  return skips;
}

const CLAUDE_PERMISSION_ARG =
  /^--(?:allowed-?tools|permission-mode|permission-prompt-tool|settings)(?:=|$)/i;

export interface AccessDiagnosis {
  status: "ok" | "warn";
  message: string;
}

/**
 * Whether a claude or agy worker may do its work headless, where nobody can
 * approve a request. Undefined when launch args set permissions that cannot be
 * judged here. Codex has a sandbox instead; see diagnoseCodexSandbox.
 */
export function diagnoseWorkerAccess(
  kind: Exclude<AgentKind, "codex">,
  args: readonly string[],
): AccessDiagnosis | undefined {
  const full =
    kind === "agy" ? agySkipsPermissions(args) : bypassesPermissions(args);
  if (full) return { status: "ok", message: "The worker has full access." };
  if (kind === "claude" && args.some((arg) => CLAUDE_PERMISSION_ARG.test(arg)))
    return undefined;
  const denied =
    kind === "agy"
      ? "agy denies shell commands in headless mode, so the worker cannot run tests"
      : "launch_args give the worker no permissions, so unless your Claude Code settings do, it cannot write files or run tests";
  return {
    status: "warn",
    message: `${denied}. Add ${FULL_ACCESS_FLAG[kind]} for full access. See docs/cli.md#choose-the-workers-access.`,
  };
}
