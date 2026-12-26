import type { BoardRoleConfig, BoardRoleEntry } from "../../src/board/types.js";
import type { SettingsChange } from "../../src/config/settings.js";

/** What one row of the panel shows about its last save. */
export type RowState<T> =
  | { phase: "saving" }
  | { phase: "saved" }
  | { phase: "conflict" }
  | { phase: "error"; wanted: T; message: string };

/** The page's write token; absent on a static snapshot, which is then read-only. */
export function readWriteToken(
  doc: Pick<Document, "querySelector">,
): string | null {
  const content = doc
    .querySelector('meta[name="fenrir-write-token"]')
    ?.getAttribute("content");
  return content && /^[0-9a-f]+$/.test(content) ? content : null;
}

/** A model typed by the user: blank means the vendor default. */
export function parseModelInput(
  raw: string,
):
  | { ok: true; model: string | null }
  | { ok: false; error: "dash" | "control" } {
  const model = raw.trim();
  if (!model) return { ok: true, model: null };
  if (model.startsWith("-")) return { ok: false, error: "dash" };
  // C0 control characters and DEL, as the server's model rule.
  const control = [...model].some((ch) => {
    const code = ch.charCodeAt(0);
    return code < 0x20 || code === 0x7f;
  });
  if (control) return { ok: false, error: "control" };
  return { ok: true, model };
}

/** Family and level of an agy model whose final suffix is a known effort. */
export function levelInModel(
  entry: Pick<BoardRoleEntry, "kind" | "efforts">,
  model: string | null,
): { family: string; level: string } | null {
  if (entry.kind !== "agy" || model === null) return null;
  const suffix = model.lastIndexOf("-");
  const family = model.slice(0, suffix);
  const level = model.slice(suffix + 1);
  return suffix > 0 && entry.efforts.includes(level) ? { family, level } : null;
}

export interface LevelChoice {
  /** The current level; null when fenrir does not know it. */
  current: string | null;
  /** The buttons in order; null is the CLI's own setting. */
  options: (string | null)[];
  /** The level is part of the model's name. */
  in_model: boolean;
  locked: boolean;
}

/** The effort buttons, or the available sibling models when effort is in the name. */
export function levelChoice(entry: BoardRoleEntry): LevelChoice {
  const embedded = levelInModel(entry, entry.model);
  const locked =
    entry.effort_locked_by_launch_args ||
    (embedded !== null && entry.locked_by_launch_args);
  if (embedded) {
    const models = new Set([
      ...entry.candidates,
      ...entry.listed,
      ...entry.used,
    ]);
    return {
      current: embedded.level,
      options: entry.efforts.filter(
        (level) =>
          level === embedded.level || models.has(`${embedded.family}-${level}`),
      ),
      in_model: true,
      locked,
    };
  }
  const options: (string | null)[] = [null, ...entry.efforts];
  if (entry.effort !== null && !options.includes(entry.effort))
    options.push(entry.effort);
  return { current: entry.effort, options, in_model: false, locked };
}

export type ConfigChange = {
  model?: string | null;
  effort?: string | null;
  home?: string | null;
};

/** The home buttons; null when the row is not shown. */
export function homeChoice(entry: BoardRoleEntry): {
  current: string | null;
  options: (string | null)[];
  missing: boolean;
} | null {
  if (entry.homes.length === 0 && entry.home === null) return null;
  const missing = entry.home !== null && !entry.homes.includes(entry.home);
  return {
    current: entry.home,
    options: [null, ...entry.homes, ...(missing ? [entry.home] : [])],
    missing,
  };
}

/** What to save when choosing another home; null when nothing changes. */
export function homeChange(
  entry: BoardRoleEntry,
  home: string | null,
): ConfigChange | null {
  return home === entry.home ? null : { home };
}

/** What to save when choosing another model. */
export function modelChange(
  entry: BoardRoleEntry,
  model: string | null,
): ConfigChange | null {
  if (entry.locked_by_launch_args || model === entry.model) return null;
  return levelInModel(entry, model) &&
    entry.effort !== null &&
    !entry.effort_locked_by_launch_args
    ? { model, effort: null }
    : { model };
}

/** What to save when choosing another effort or sibling model. */
export function levelChange(
  entry: BoardRoleEntry,
  level: string | null,
): ConfigChange | null {
  const choice = levelChoice(entry);
  if (choice.locked || level === choice.current) return null;
  const embedded = levelInModel(entry, entry.model);
  if (embedded)
    return level === null ? null : { model: `${embedded.family}-${level}` };
  return { effort: level };
}

/** Menu groups in priority order, keeping each model only in its first group. */
export function menuGroups(entry: BoardRoleEntry): {
  configured: string[];
  listed: string[];
  used: string[];
} {
  const configured = [...new Set(entry.candidates)];
  const listed = [...new Set(entry.listed)].filter(
    (m) => !configured.includes(m),
  );
  const used = [...new Set(entry.used)].filter(
    (m) => !configured.includes(m) && !listed.includes(m),
  );
  return { configured, listed, used };
}

/** Model and effort as one label, omitting fields that are unknown. */
export function modelAndEffort(
  model: string | null,
  effort: string | null,
): string | null {
  if (model === null) return effort;
  return effort === null ? model : `${model} · ${effort}`;
}

export type SaveResult =
  | { ok: true; config: BoardRoleConfig }
  | {
      ok: false;
      status: number;
      code: string;
      message: string;
      config: BoardRoleConfig | null;
    };

/** Where a save goes: a role, the managed host, or the settings outside both. */
export type SaveTarget = { role: string } | "host" | "settings";

/** Save changes for an existing role or managed host, or of other settings. */
export async function saveConfig(
  target: SaveTarget,
  change: ConfigChange | SettingsChange,
  revision: string,
  token: string,
  send: typeof fetch = fetch,
): Promise<SaveResult> {
  let response: Response;
  try {
    const path =
      typeof target === "string"
        ? `/api/config/${target}`
        : `/api/config/roles/${encodeURIComponent(target.role)}`;
    response = await send(path, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        "X-Fenrir-Token": token,
      },
      body: JSON.stringify({ ...change, revision }),
    });
  } catch {
    return { ok: false, status: 0, code: "offline", message: "", config: null };
  }
  const body = (await response.json().catch(() => ({}))) as {
    roles_config?: BoardRoleConfig;
    code?: string;
    error?: string;
  };
  if (response.ok && body.roles_config)
    return { ok: true, config: body.roles_config };
  return {
    ok: false,
    status: response.status,
    code: body.code ?? "failed",
    message: body.error ?? "",
    config: body.roles_config ?? null,
  };
}

/**
 * Follows this page's own saves from one file revision to the next, so that a
 * second choice made while the first is being saved is not refused as a
 * conflict. A change made by anyone else is not followed: that save is refused.
 */
export function revisionChain() {
  const next = new Map<string, string>();
  return {
    /** The revision the file has now, as far as own saves changed it. */
    current(seen: string): string {
      let revision = seen;
      for (let to = next.get(revision); to; to = next.get(revision))
        revision = to;
      return revision;
    },
    /** The file is at `revision`; `from` is the one an own save replaced. */
    now(revision: string, from?: string): void {
      if (from !== undefined) next.set(from, revision);
      // Equal content has an equal revision: a chain must end at the present one.
      next.delete(revision);
    },
  };
}

/**
 * What the settings panel shows: the server's overview, unless this page just
 * saved and the overview has not caught up yet. Once both carry the same file
 * revision, the overview wins: it also carries newer run data, such as models
 * runs used, that the save response does not.
 */
export function pickShown(
  config: BoardRoleConfig,
  latest: BoardRoleConfig | null,
): BoardRoleConfig {
  return latest && latest.revision !== config.revision ? latest : config;
}

/**
 * Row states once the server reports a newer file: errors and conflicts were
 * about the file before it, so they go; a save still in flight stays.
 */
export function rowsForNewFile<T extends { phase: string }>(
  rows: Record<string, T>,
): Record<string, T> {
  return Object.fromEntries(
    Object.entries(rows).filter(([, row]) => row.phase === "saving"),
  );
}
