import { stringify } from "yaml";
import type { AgentProbe } from "../adapters/probe.js";
import type { AgentKind } from "../config/index.js";

export interface DraftInput {
  probes: AgentProbe[];
  platform: NodeJS.Platform;
  packageJson?: { scripts?: Record<string, string> };
  packageManager?: "pnpm" | "npm" | "yarn" | "bun";
}

function chooseKind(probes: AgentProbe[], worker: AgentKind): AgentKind {
  const order: AgentKind[] = ["agy", "claude", "codex"];
  const candidates = order
    .map((kind) => probes.find((probe) => probe.kind === kind))
    .filter((probe): probe is AgentProbe =>
      Boolean(probe?.version && probe.kind !== worker),
    );
  return (
    (candidates.find((probe) => probe.auth !== "failed") ?? candidates[0])
      ?.kind ?? worker
  );
}

/**
 * A managed host section (ADR 0009). Its permissions cover what the fenrir
 * skill asks of a host, except merging, which the front does once the user agrees.
 */
export function draftHost(
  verification: Record<string, string | string[]>,
): string {
  const commands = [...new Set(Object.values(verification).flat())];
  const allowed = [
    "Read",
    "Grep",
    "Glob",
    "Agent",
    "Edit(/.fenrir/runs/**)",
    "Write(/.fenrir/runs/**)",
    "Edit(/.worktree/**)",
    "Write(/.worktree/**)",
    ...["mark", "task", "ticket", "dispatch", "status"].map(
      (name) => `Bash(fenrir ${name}:*)`,
    ),
    "Bash(git:*)",
    // Agent output is copied into the run's records, not written out again.
    "Bash(cp:*)",
    ...["pr create", "pr view", "pr checks", "run view", "issue view"].map(
      (name) => `Bash(gh ${name}:*)`,
    ),
    ...commands.map((command) => `Bash(${command}:*)`),
  ];
  const host = {
    kind: "claude",
    launch_args: [
      "--permission-mode",
      "default",
      "--strict-mcp-config",
      "--tools",
      "Bash,Read,Grep,Glob,Write,Edit,Agent",
      "--allowedTools",
      allowed.join(","),
      "--disallowedTools",
      [
        "Bash(gh pr merge:*)",
        "Bash(git push --force:*)",
        "Bash(git push -f:*)",
        "Bash(fenrir host:*)",
      ].join(","),
    ],
    max_turns: 30,
  };
  return [
    "# Managed host: fenrir starts and closes the host of each run. Remove this section to be the host yourself.",
    "# The rules guard against mistakes; they are not a sandbox. Add the commands your project needs.",
    stringify({ host }, { lineWidth: 0 }),
  ].join("\n");
}

/** Render a safe starter configuration from detected agent CLIs. */
export function draftConfig(input: DraftInput): string {
  const installed = input.probes.filter((probe) => probe.version);
  if (installed.length === 0) {
    throw new Error(
      "No supported agent CLI found (claude, codex or agy). Install one and rerun fenrir setup.",
    );
  }
  const worker = (["codex", "claude", "agy"] as AgentKind[]).find((kind) =>
    installed.some((probe) => probe.kind === kind),
  ) as AgentKind;
  const planner = chooseKind(installed, worker);
  const reviewer = chooseKind(installed, worker);
  const args = (kind: AgentKind, role: "worker" | "readonly"): string[] => {
    if (kind !== "codex") return [];
    const result =
      role === "worker"
        ? ["--sandbox", "workspace-write"]
        : ["--sandbox", "read-only"];
    // A worker runs tests, which start processes; only the elevated sandbox lets
    // Node read their output.
    if (input.platform === "win32")
      result.push(
        "-c",
        `windows.sandbox="${role === "worker" ? "elevated" : "unelevated"}"`,
      );
    return result;
  };
  const roles = {
    planner: {
      packet: "plan-partner",
      kind: planner,
      launch_args: args(planner, "readonly"),
    },
    worker: {
      packet: "worker",
      kind: worker,
      launch_args: args(worker, "worker"),
    },
    reviewer: {
      packet: "reviewer",
      kind: reviewer,
      launch_args: args(reviewer, "readonly"),
    },
  };
  const verification: Record<string, string | string[]> = {};
  const scripts = input.packageJson?.scripts;
  const pm = input.packageManager ?? "npm";
  const command = (script: string) =>
    pm === "npm" ? `npm run ${script}` : `${pm} ${script}`;
  const keys: [string, string][] = [
    ["lint", "lint"],
    ["type_check", "type-check"],
    ["test", "test"],
    ["build", "build"],
  ];
  const full: string[] = [];
  if (scripts) {
    for (const [key, script] of keys) {
      if (scripts[script] !== undefined) {
        verification[key] = command(script);
        full.push(command(script));
      }
    }
    if (full.length) verification.full = full;
  }
  const config = {
    roles,
    plan_partner: "planner",
    review: { role: "reviewer", max_cycles: 2 },
    verification,
    skills: { optional: [] },
    agents: {
      claude: { command: "claude" },
      codex: { command: "codex" },
      agy: { command: "agy" },
    },
  };
  const comments = [
    "# .fenrir/config.yaml drafted by fenrir setup.",
    "# Built-in packets update with fenrir; copy one into .fenrir/roles/ to customize it.",
    "# Launch args are explicit and keep each agent inside its configured sandbox.",
  ];
  if (input.platform === "win32" && worker === "codex")
    comments.push(
      "# Codex's elevated Windows sandbox needs one setup with administrator approval: start codex once and accept it.",
      "# fenrir doctor reports whether that has happened.",
    );
  if (!scripts)
    comments.push(
      "# Add verification commands under package.json scripts to populate verification.",
    );
  return `${comments.join("\n")}\n\n${stringify(config, { lineWidth: 0 })}`;
}
