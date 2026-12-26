import { relative } from "node:path";
import { parseDocument } from "yaml";
import type { z } from "zod";
import { type Homes, homeNames, loadHomes } from "../config/homes.js";
import {
  type AgentKind,
  configRevision,
  findConfig,
  type SettingsChange,
} from "../config/index.js";
import {
  agentKindSchema,
  configSchema,
  configuredEffort,
  configuredModel,
  EFFORT_LEVELS,
  effortInModel,
  modelInArgs,
  setsEffort,
  setsModel,
} from "../config/schema.js";
import type { RunEvent } from "../events/schema.js";
import { readReplaced } from "../run/store.js";
import type {
  AgentLane,
  BoardRoleConfig,
  BoardRoleEntry,
  BoardSettings,
} from "./types.js";

/** Models each vendor's attempts and host turns ran with, newest first, without repeats. */
export function usedModels(
  lanes: readonly Pick<
    AgentLane,
    "kind" | "model" | "started_at" | "dispatched_at"
  >[],
  events: readonly RunEvent[] = [],
): Map<AgentKind, string[]> {
  const models = lanes.map((lane) => ({
    kind: lane.kind,
    model: lane.model,
    at: lane.started_at || lane.dispatched_at || "",
  }));
  for (const event of events) {
    if (
      (event.type === "host.turn_started" ||
        event.type === "host.turn_ended") &&
      event.model !== undefined
    ) {
      models.push({ kind: "claude", model: event.model, at: event.at });
    }
  }
  const used = new Map<AgentKind, string[]>();
  for (const lane of models.sort((a, b) => b.at.localeCompare(a.at))) {
    if (!lane.model) continue;
    const list = used.get(lane.kind) ?? [];
    if (!list.includes(lane.model)) list.push(lane.model);
    used.set(lane.kind, list);
  }
  return used;
}

/** The first problem with the field it is about, as `review.max_cycles: ...`. */
function issueText(
  issue: { path: PropertyKey[]; message: string } | undefined,
): string {
  if (!issue) return "Invalid config.";
  const path = issue.path.map(String).join(".");
  return path ? `${path}: ${issue.message}` : issue.message;
}

function has(input: unknown, path: string[]): boolean {
  let value = input;
  for (const key of path) {
    if (value === null || typeof value !== "object") return false;
    if (!Object.hasOwn(value, key)) return false;
    value = (value as Record<string, unknown>)[key];
  }
  return true;
}

/** `input` is the file as written, which tells a set value from a default. */
function settingsOf(
  config: z.infer<typeof configSchema>,
  input: unknown,
): BoardSettings {
  const { host, sub_tickets, review, board, agents } = config;
  const values: SettingsChange = {
    ...(host
      ? { "host.max_open": host.max_open, "host.max_turns": host.max_turns }
      : {}),
    "sub_tickets.max_parallel": sub_tickets.max_parallel,
    "sub_tickets.max_count": sub_tickets.max_count,
    "review.max_cycles": review.max_cycles,
    "board.auto_start": board.auto_start,
  };
  const kinds = agentKindSchema.options;
  return {
    values,
    defaults: [
      ...Object.keys(values),
      ...kinds.map((kind) => `agents.${kind}.command`),
    ].filter((key) => !has(input, key.split("."))),
    host_launch_args: host ? host.launch_args : null,
    roles: Object.entries(config.roles).map(([name, role]) => ({
      name,
      kind: role.kind,
      packet: role.packet ?? null,
      instructions: role.instructions ?? null,
      launch_args: role.launch_args,
      plan_partner: config.plan_partner === name,
      reviewer: review.role === name,
    })),
    agents: kinds.map((kind) => ({ kind, ...agents[kind] })),
    skills: config.skills.optional,
  };
}

export async function readRoleConfig(
  root: string,
  usedModels: ReadonlyMap<AgentKind, readonly string[]>,
  listedModels: (
    kind: AgentKind,
    command: string,
  ) => readonly string[] = () => [],
  withSettings = false,
): Promise<BoardRoleConfig> {
  let found: { path: string; legacy: boolean };
  try {
    found = await findConfig(root);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Config file is missing.";
    if (/Both .* exist/.test(message))
      return {
        status: "invalid",
        path: null,
        legacy: false,
        revision: null,
        roles: [],
        host: null,
        settings: null,
        error: "Both config files exist.",
      };
    return {
      status: "missing",
      path: null,
      legacy: false,
      revision: null,
      roles: [],
      host: null,
      settings: null,
      error: null,
    };
  }
  let text: string;
  try {
    text = await readReplaced(found.path);
  } catch (error) {
    return {
      status: "invalid",
      path: relative(root, found.path).replaceAll("\\", "/"),
      legacy: found.legacy,
      revision: null,
      roles: [],
      host: null,
      settings: null,
      error: error instanceof Error ? error.message : "Cannot read config.",
    };
  }
  const document = parseDocument(text);
  if (document.errors.length)
    return {
      status: "invalid",
      path: relative(root, found.path).replaceAll("\\", "/"),
      legacy: found.legacy,
      revision: configRevision(text),
      roles: [],
      host: null,
      settings: null,
      error: "Invalid YAML config.",
    };
  let input: unknown;
  try {
    input = document.toJS({ maxAliasCount: 100 });
  } catch {
    // Too many alias expansions: shown as invalid, never a crash.
    input = undefined;
  }
  const parsed = configSchema.safeParse(input);
  if (!parsed.success)
    return {
      status: "invalid",
      path: relative(root, found.path).replaceAll("\\", "/"),
      legacy: found.legacy,
      revision: configRevision(text),
      roles: [],
      host: null,
      settings: null,
      error: issueText(parsed.error.issues[0]),
    };
  // Invalid local homes must never prevent the project board from loading.
  let homes: Homes;
  try {
    homes = await loadHomes();
  } catch {
    homes = {};
  }
  const entry = (
    name: string,
    role: {
      kind: AgentKind;
      model?: string | undefined;
      effort?: string | undefined;
      home?: string | undefined;
      launch_args: string[];
    },
    host = false,
  ): BoardRoleEntry => {
    const candidates = [...new Set(parsed.data.agents[role.kind].models)];
    const listed = [
      ...new Set(
        listedModels(role.kind, parsed.data.agents[role.kind].command),
      ),
    ].filter((model) => !candidates.includes(model));
    const used = [...new Set(usedModels.get(role.kind) ?? [])].filter(
      (model) => !candidates.includes(model) && !listed.includes(model),
    );
    const modelEffort = effortInModel(
      role.kind,
      modelInArgs(role.kind, role.launch_args),
    );
    const settings = {
      launch_args: role.launch_args,
      ...(role.model === undefined ? {} : { model: role.model }),
      ...(role.effort === undefined ? {} : { effort: role.effort }),
    };
    return {
      name,
      kind: role.kind,
      home: host ? null : (role.home ?? null),
      homes: host ? [] : homeNames(homes, role.kind),
      model: configuredModel(role.kind, settings) ?? null,
      effort:
        configuredEffort(role.kind, settings) ?? modelEffort?.effort ?? null,
      efforts: [...EFFORT_LEVELS[role.kind]],
      effort_locked_by_launch_args:
        setsEffort(role.kind, role.launch_args) || modelEffort !== null,
      candidates,
      listed,
      used,
      locked_by_launch_args: setsModel(role.kind, role.launch_args),
    };
  };
  return {
    status: "ok",
    path: relative(root, found.path).replaceAll("\\", "/"),
    legacy: found.legacy,
    revision: configRevision(text),
    roles: Object.entries(parsed.data.roles).map(([name, role]) =>
      entry(name, role),
    ),
    host: parsed.data.host ? entry("host", parsed.data.host, true) : null,
    settings: withSettings ? settingsOf(parsed.data, input) : null,
    error: null,
  };
}
