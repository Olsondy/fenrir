import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { AgentKind, FenrirConfig } from "../config/index.js";
import { resolveCommand } from "../run/command.js";
import { getAdapter } from "./index.js";

const execute = promisify(execFile);

export async function probe(
  command: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ stdout: string; stderr: string }> {
  const [file = command, ...rest] = await resolveCommand([command, ...args], {
    env,
  });
  const execution = execute(file, rest, {
    cwd,
    windowsHide: true,
    timeout: 10_000,
    maxBuffer: 1024 * 1024,
    encoding: "utf8",
    shell: false,
    env: { ...env, GH_PROMPT_DISABLED: "1" },
  });
  execution.child.stdin?.end();
  return execution;
}

export function failure(error: unknown): string {
  const detail = error as NodeJS.ErrnoException & {
    killed?: boolean;
    signal?: string;
  };
  if (detail.killed) return "probe timed out or exceeded its output limit";
  if (detail.signal) return `terminated by ${detail.signal}`;
  return `error ${detail.code ?? "unknown"}`;
}

export interface AgentProbe {
  kind: AgentKind;
  version: string | null;
  auth: "ok" | "failed" | "unchecked";
}

export async function probeAgents(
  cwd: string,
  config?: Pick<FenrirConfig, "agents">,
): Promise<AgentProbe[]> {
  const kinds: AgentKind[] = ["claude", "codex", "agy"];
  return Promise.all(
    kinds.map(async (kind): Promise<AgentProbe> => {
      const command = config?.agents[kind]?.command ?? kind;
      const adapter = getAdapter(kind, config);
      let version: string | null = null;
      try {
        version = await adapter.version();
      } catch {
        return {
          kind,
          version: null,
          auth: kind === "agy" ? "unchecked" : "failed",
        };
      }
      if (kind === "agy") return { kind, version, auth: "unchecked" };
      try {
        await probe(
          command,
          kind === "claude" ? ["auth", "status"] : ["login", "status"],
          cwd,
        );
        return { kind, version, auth: "ok" };
      } catch {
        return { kind, version, auth: "failed" };
      }
    }),
  );
}
