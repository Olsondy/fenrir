import { createHash, randomUUID } from "node:crypto";
import { readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { isMap, isScalar, parseDocument, stringify } from "yaml";
import { retryTransient } from "../run/store.js";
import { findConfig } from "./index.js";
import { configSchema, modelNameSchema, setsModel } from "./schema.js";

export function configRevision(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export class ConfigEditError extends Error {
  constructor(
    readonly code:
      | "configMissing"
      | "configInvalid"
      | "configConflict"
      | "unknownRole"
      | "invalidModel"
      | "modelInLaunchArgs",
    readonly status: 404 | 409 | 422,
    message: string,
  ) {
    super(message);
    this.name = "ConfigEditError";
  }
}

/** The text with every key the same except roles.<role>.model, edited through the Document API. */
function rewriteRoleModel(
  text: string,
  role: string,
  model: string | null,
): string {
  const document = parseDocument(text);
  const path = ["roles", role, "model"];
  if (model === null) document.deleteIn(path);
  else document.setIn(path, model);
  return document.toString();
}

/** One-line YAML for a scalar: plain when that reads back as the same string, quoted otherwise. */
function scalarText(model: string): string {
  return stringify(model, { lineWidth: 0 }).trimEnd();
}

/** Start of the line holding `offset`. */
function lineStart(text: string, offset: number): number {
  return text.lastIndexOf("\n", offset - 1) + 1;
}

/**
 * Changes only the text of roles.<role>.model: the value is replaced, the line
 * removed, or a line inserted above the role's first key. Every other byte of
 * the file stays as written. Layouts this cannot splice safely (a flow mapping,
 * a multi-line value) fall back to the Document API, which may re-format.
 */
function spliceRoleModel(
  text: string,
  role: string,
  model: string | null,
): string | null {
  const document = parseDocument(text);
  const map = document.getIn(["roles", role], true);
  if (!isMap(map) || map.flow) return null;
  const pair = map.items.find(
    (item) => isScalar(item.key) && item.key.value === "model",
  );
  const value = pair?.value;
  if (pair && isScalar(value) && value.range && isScalar(pair.key)) {
    const [from, to] = value.range;
    if (text.slice(from, to).includes("\n")) return null;
    if (model !== null)
      return `${text.slice(0, from)}${scalarText(model)}${text.slice(to)}`;
    const keyStart = pair.key.range?.[0];
    if (keyStart === undefined) return null;
    const begin = lineStart(text, keyStart);
    const newline = text.indexOf("\n", to);
    const finish = newline === -1 ? text.length : newline + 1;
    // Only a line that holds nothing but this pair (and a comment) is removed.
    if (text.slice(begin, keyStart).trim()) return null;
    return text.slice(0, begin) + text.slice(finish);
  }
  if (pair || model === null) return pair ? null : text;
  const first = map.items[0]?.key;
  const firstStart = isScalar(first) ? first.range?.[0] : undefined;
  if (firstStart === undefined) return null;
  const begin = lineStart(text, firstStart);
  const indent = text.slice(begin, firstStart);
  if (indent.trim()) return null;
  return `${text.slice(0, begin)}${indent}model: ${scalarText(model)}\n${text.slice(begin)}`;
}

/** The new file text with only roles.<role>.model set (a string) or removed (null). */
export function setRoleModel(
  text: string,
  role: string,
  model: string | null,
): string {
  const document = parseDocument(text);
  if (!document.hasIn(["roles", role]))
    throw new ConfigEditError("unknownRole", 404, `Unknown role "${role}".`);
  const expected = parseDocument(rewriteRoleModel(text, role, model)).toJS();
  const spliced = spliceRoleModel(text, role, model);
  // The splice must mean exactly what the Document edit means; otherwise use the latter.
  if (
    spliced !== null &&
    isDeepStrictEqual(parseDocument(spliced).toJS(), expected)
  )
    return spliced;
  return rewriteRoleModel(text, role, model);
}

export async function editRoleModel(
  root: string,
  role: string,
  model: string | null,
  options: { expectedRevision: string },
): Promise<{ path: string; legacy: boolean; revision: string; text: string }> {
  let found: { path: string; legacy: boolean };
  try {
    found = await findConfig(root);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (
      code === "ENOENT" ||
      (error instanceof Error && /missing/i.test(error.message))
    )
      throw new ConfigEditError(
        "configMissing",
        422,
        "Config file is missing.",
      );
    throw new ConfigEditError(
      "configInvalid",
      422,
      error instanceof Error ? error.message : "Invalid config.",
    );
  }
  let text: string;
  try {
    text = await readFile(found.path, "utf8");
  } catch {
    throw new ConfigEditError("configMissing", 422, "Config file is missing.");
  }
  if (configRevision(text) !== options.expectedRevision)
    throw new ConfigEditError(
      "configConflict",
      409,
      "Config changed; reload and try again.",
    );
  const parsed = parseDocument(text);
  if (parsed.errors.length)
    throw new ConfigEditError("configInvalid", 422, "Invalid YAML config.");
  const input = parsed.toJS({ maxAliasCount: 100 });
  const valid = configSchema.safeParse(input);
  if (!valid.success)
    throw new ConfigEditError("configInvalid", 422, "Invalid config.");
  const roleConfig = valid.data.roles[role];
  if (!roleConfig)
    throw new ConfigEditError("unknownRole", 404, `Unknown role "${role}".`);
  if (model !== null) {
    const checked = modelNameSchema.safeParse(model);
    if (!checked.success)
      throw new ConfigEditError(
        "invalidModel",
        422,
        checked.error.issues[0]?.message ?? "Invalid model.",
      );
    if (setsModel(roleConfig.kind, roleConfig.launch_args))
      throw new ConfigEditError(
        "modelInLaunchArgs",
        422,
        "This role sets its model in launch_args.",
      );
  }
  let next: string;
  try {
    next = setRoleModel(text, role, model);
  } catch (error) {
    if (error instanceof ConfigEditError) throw error;
    throw new ConfigEditError("configInvalid", 422, "Invalid config.");
  }
  const reparsed = parseDocument(next);
  if (
    reparsed.errors.length ||
    !configSchema.safeParse(reparsed.toJS({ maxAliasCount: 100 })).success
  )
    throw new ConfigEditError("configInvalid", 422, "Invalid config.");
  // Replace atomically, keeping the file's permissions. A write failure is not
  // a config error: it propagates and the caller reports it as a server error.
  const temporary = `${found.path}.${randomUUID()}.tmp`;
  const { mode } = await stat(found.path);
  try {
    await writeFile(temporary, next, { mode });
    await retryTransient(() => rename(temporary, found.path));
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
  return { ...found, revision: configRevision(next), text: next };
}
