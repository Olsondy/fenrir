import { stringify } from "yaml";
import { FULL_ACCESS_FLAG } from "../adapters/access.js";
import type { AgentProbe } from "../adapters/probe.js";
import { type AgentKind, HOME_FIELDS } from "../config/index.js";
import { workerHome } from "./worker-home.js";

export interface DraftInput {
  probes: AgentProbe[];
  platform: NodeJS.Platform;
  packageJson?: { scripts?: Record<string, string> };
  packageManager?: "pnpm" | "npm" | "yarn" | "bun";
  /** Give the worker its own directory; agy has none. */
  separateSessions?: boolean;
  /** Chosen by the user; the defaults are draftWorker and draftReviewer. */
  worker?: AgentKind;
  reviewer?: AgentKind;
  planner?: AgentKind;
}

/** Another vendor than the worker's when there is one. */
export function draftReviewer(
  probes: AgentProbe[],
  worker: AgentKind,
): AgentKind {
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

/** The worker's agent: the first of codex, claude and agy that is installed. */
export function draftWorker(probes: AgentProbe[]): AgentKind | undefined {
  return (["codex", "claude", "agy"] as AgentKind[]).find((kind) =>
    probes.some((probe) => probe.version && probe.kind === kind),
  );
}

/** The launch args setup writes for a role; only the worker gets full access. */
export function roleArgs(
  kind: AgentKind,
  worker: boolean,
  platform: NodeJS.Platform,
): string[] {
  // ADR 0018: nobody can approve a headless worker's requests.
  if (worker) return [FULL_ACCESS_FLAG[kind]];
  if (kind !== "codex") return [];
  const result = ["--sandbox", "read-only"];
  if (platform === "win32") result.push("-c", 'windows.sandbox="unelevated"');
  return result;
}

/** Render a safe starter configuration from detected agent CLIs. */
export function draftConfig(input: DraftInput): string {
  const installed = input.probes.filter((probe) => probe.version);
  const worker = input.worker ?? draftWorker(input.probes);
  if (worker === undefined) {
    throw new Error(
      "No supported agent CLI found (claude, codex or agy). Install one and rerun fenrir setup.",
    );
  }
  const reviewer = input.reviewer ?? draftReviewer(installed, worker);
  const planner = input.planner ?? reviewer;
  const roles = {
    planner: {
      packet: "plan-partner",
      kind: planner,
      launch_args: roleArgs(planner, false, input.platform),
    },
    worker: {
      packet: "worker",
      kind: worker,
      ...(input.separateSessions && worker !== "agy"
        ? { [HOME_FIELDS[worker]]: workerHome(worker) }
        : {}),
      launch_args: roleArgs(worker, true, input.platform),
    },
    reviewer: {
      packet: "reviewer",
      kind: reviewer,
      launch_args: roleArgs(reviewer, false, input.platform),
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
    "# Launch args are explicit; fenrir passes them on unchanged.",
    "# The worker has full access: it can change any file you can, and use the network.",
    "# To limit it, see docs/cli.md#choose-the-workers-access.",
  ];
  if (!scripts)
    comments.push(
      "# Add verification commands under package.json scripts to populate verification.",
    );
  return `${comments.join("\n")}\n\n${stringify(config, { lineWidth: 0 })}`;
}
