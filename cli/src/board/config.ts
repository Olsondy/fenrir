import { readFile } from "node:fs/promises";
import { relative } from "node:path";
import { parseDocument } from "yaml";
import { type AgentKind, configRevision, findConfig } from "../config/index.js";
import { configSchema, setsModel } from "../config/schema.js";
import type { AgentLane, BoardRoleConfig } from "./types.js";

/** Models each vendor's attempts ran with, newest attempt first, without repeats. */
export function usedModels(
  lanes: readonly Pick<
    AgentLane,
    "kind" | "model" | "started_at" | "dispatched_at"
  >[],
): Map<AgentKind, string[]> {
  const at = (lane: (typeof lanes)[number]) =>
    lane.started_at || lane.dispatched_at || "";
  const used = new Map<AgentKind, string[]>();
  for (const lane of [...lanes].sort((a, b) => at(b).localeCompare(at(a)))) {
    if (!lane.model) continue;
    const list = used.get(lane.kind) ?? [];
    if (!list.includes(lane.model)) list.push(lane.model);
    used.set(lane.kind, list);
  }
  return used;
}

export async function readRoleConfig(
  root: string,
  usedModels: ReadonlyMap<AgentKind, readonly string[]>,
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
        error: "Both config files exist.",
      };
    return {
      status: "missing",
      path: null,
      legacy: false,
      revision: null,
      roles: [],
      error: null,
    };
  }
  let text: string;
  try {
    text = await readFile(found.path, "utf8");
  } catch (error) {
    return {
      status: "invalid",
      path: relative(root, found.path).replaceAll("\\", "/"),
      legacy: found.legacy,
      revision: null,
      roles: [],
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
      error: parsed.error.issues[0]?.message ?? "Invalid config.",
    };
  const roles = Object.entries(parsed.data.roles).map(([name, role]) => {
    const candidates = [...new Set(parsed.data.agents[role.kind].models)];
    const used = [...new Set(usedModels.get(role.kind) ?? [])].filter(
      (model) => !candidates.includes(model),
    );
    return {
      name,
      kind: role.kind,
      model: role.model ?? null,
      candidates,
      used,
      locked_by_launch_args: setsModel(role.kind, role.launch_args),
    };
  });
  return {
    status: "ok",
    path: relative(root, found.path).replaceAll("\\", "/"),
    legacy: found.legacy,
    revision: configRevision(text),
    roles,
    error: null,
  };
}
