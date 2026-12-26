import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import {
  type ConfigChange,
  type ConfigTarget,
  SETTING_KEYS,
  type SettingsChange,
} from "../config/index.js";

/** The largest JSON body a config write accepts. */
export const MAX_WRITE_BODY = 4096;

export class WriteRequestError extends Error {
  constructor(
    readonly status: 400 | 403 | 413 | 415,
    message: string,
  ) {
    super(message);
    this.name = "WriteRequestError";
  }
}

function header(req: IncomingMessage, name: string): string {
  const value = req.headers[name];
  return (Array.isArray(value) ? value[0] : value) ?? "";
}

/**
 * The checks every board write passes before its body is read: the page's own
 * origin (a browser always sends Origin on a cross-site or non-GET fetch), the
 * per-server token embedded only in the page this server served, and JSON.
 * The Host header is checked earlier, for every request.
 */
export function checkWriteRequest(req: IncomingMessage, token: string): void {
  if (header(req, "origin") !== `http://${header(req, "host")}`)
    throw new WriteRequestError(403, "Requests must come from the board page.");
  const supplied = Buffer.from(header(req, "x-fenrir-token"));
  const expected = Buffer.from(token);
  if (
    supplied.length !== expected.length ||
    !timingSafeEqual(supplied, expected)
  )
    throw new WriteRequestError(403, "Missing or wrong board token.");
  const type = header(req, "content-type").split(";", 1)[0]?.trim();
  if (type !== "application/json")
    throw new WriteRequestError(415, "Send the body as application/json.");
}

/** Reads at most `limit` bytes; a longer body is refused without buffering it. */
export async function readBody(
  req: IncomingMessage,
  limit = MAX_WRITE_BODY,
): Promise<string> {
  if (Number(header(req, "content-length")) > limit)
    throw new WriteRequestError(413, "The request body is too large.");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > limit)
      throw new WriteRequestError(413, "The request body is too large.");
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function parseObject(text: string): Record<string, unknown> {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new WriteRequestError(400, "The body is not valid JSON.");
  }
  if (body === null || typeof body !== "object" || Array.isArray(body))
    throw new WriteRequestError(400, "Send a JSON object.");
  return body as Record<string, unknown>;
}

/** Only the listed settings, each a number or a boolean; the schema checks the value. */
export function parseSettingsBody(text: string): {
  change: SettingsChange;
  revision: string;
} {
  const { revision, ...fields } = parseObject(text);
  const names = Object.keys(fields);
  const known: readonly string[] = SETTING_KEYS;
  if (names.some((name) => !known.includes(name)))
    throw new WriteRequestError(
      400,
      `Send only a revision and ${SETTING_KEYS.join(", ")}.`,
    );
  if (typeof revision !== "string" || names.length === 0)
    throw new WriteRequestError(400, "Send a revision and a setting.");
  const change: SettingsChange = {};
  for (const key of SETTING_KEYS) {
    if (!Object.hasOwn(fields, key)) continue;
    const value = fields[key];
    if (typeof value !== "number" && typeof value !== "boolean")
      throw new WriteRequestError(400, `${key} must be a number or a boolean.`);
    change[key] = value;
  }
  return { change, revision };
}

/** An absent field is unchanged; a blank string clears it, as does null. */
export function parseChangeBody(text: string): {
  change: ConfigChange;
  revision: string;
} {
  const body = parseObject(text);
  if (
    Object.keys(body).some(
      (key) =>
        key !== "model" &&
        key !== "effort" &&
        key !== "home" &&
        key !== "revision",
    )
  )
    throw new WriteRequestError(
      400,
      "Send only model, effort, home and revision.",
    );
  const { revision, ...fields } = body;
  if (typeof revision !== "string" || Object.keys(fields).length === 0)
    throw new WriteRequestError(
      400,
      "Send a revision and model, effort or home.",
    );
  const change: ConfigChange = {};
  for (const key of ["model", "effort", "home"] as const) {
    if (!Object.hasOwn(fields, key)) continue;
    const value = fields[key];
    if (value !== null && typeof value !== "string")
      throw new WriteRequestError(400, `${key} must be a string or null.`);
    change[key] = typeof value === "string" && value.trim() ? value : null;
  }
  return { change, revision };
}

/** What a write route addresses: an existing section, or the listed settings. */
export type WriteTarget = ConfigTarget | { kind: "settings" };
export function configTarget(pathname: string): WriteTarget | null {
  if (pathname === "/api/config/settings") return { kind: "settings" };
  if (pathname === "/api/config/host") return { kind: "host" };
  const match = /^\/api\/config\/roles\/([^/]+)$/.exec(pathname);
  if (!match?.[1]) return null;
  try {
    return { kind: "role", role: decodeURIComponent(match[1]) };
  } catch {
    throw new WriteRequestError(400, "Malformed role name.");
  }
}
