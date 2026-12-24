import type { BoardRoleConfig, BoardRoleEntry } from "../../src/board/types.js";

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

/** Menu groups: configured candidates, then models runs used that the config does not list. */
export function menuGroups(entry: BoardRoleEntry): {
  configured: string[];
  used: string[];
} {
  const configured = [...new Set(entry.candidates)];
  const used = [...new Set(entry.used)].filter((m) => !configured.includes(m));
  return { configured, used };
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

/** Save model and effort changes for an existing role or managed host. */
export async function saveConfig(
  target: { role: string } | "host",
  change: { model?: string | null; effort?: string | null },
  revision: string,
  token: string,
  send: typeof fetch = fetch,
): Promise<SaveResult> {
  let response: Response;
  try {
    const path =
      target === "host"
        ? "/api/config/host"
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
 * What the roles section shows: the server's overview, unless this page just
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
