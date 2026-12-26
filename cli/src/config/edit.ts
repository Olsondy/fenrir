import { createHash, randomUUID } from "node:crypto";
import { chmod, rename, rm, stat, writeFile } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { isMap, isScalar, parseDocument, stringify } from "yaml";
import { readReplaced, retryTransient } from "../run/store.js";
import { homeNameSchema, loadHomes, resolveHome } from "./homes.js";
import { findConfig } from "./index.js";
import {
  configSchema,
  effortInModel,
  effortSchema,
  type FenrirConfig,
  modelInArgs,
  modelNameSchema,
  setsEffort,
  setsModel,
} from "./schema.js";
import type { SettingsChange } from "./settings.js";

export type ConfigTarget = { kind: "role"; role: string } | { kind: "host" };
/** An absent key is left as it is; null removes it. */
export interface ConfigChange {
  model?: string | null;
  effort?: string | null;
  home?: string | null;
}

function targetPath(target: ConfigTarget): string[] {
  return target.kind === "host" ? ["host"] : ["roles", target.role];
}

function missingTarget(target: ConfigTarget): ConfigEditError {
  return target.kind === "host"
    ? new ConfigEditError("hostMissing", 404, "Managed host is not configured.")
    : new ConfigEditError("unknownRole", 404, `Unknown role "${target.role}".`);
}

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
      | "hostMissing"
      | "invalidModel"
      | "invalidEffort"
      | "unknownHome"
      | "modelInLaunchArgs"
      | "effortInLaunchArgs"
      | "effortInModel"
      | "invalidSetting",
    readonly status: 404 | 409 | 422,
    message: string,
  ) {
    super(message);
    this.name = "ConfigEditError";
  }
}

/** Edit the requested fields together through the Document API as a fallback. */
function rewriteConfigFields(
  text: string,
  target: ConfigTarget,
  change: ConfigChange,
): string {
  const document = parseDocument(text);
  for (const key of ["model", "effort", "home"] as const) {
    const value = change[key];
    const path = [...targetPath(target), key];
    if (value === null) document.deleteIn(path);
    else if (value !== undefined) document.setIn(path, value);
  }
  return document.toString();
}

type Scalar = string | number | boolean;

/** One-line YAML for a scalar: plain when that reads back as the same string, quoted otherwise. */
function scalarText(value: Scalar): string {
  return stringify(value, { lineWidth: 0 }).trimEnd();
}

/** Start of the line holding `offset`. */
function lineStart(text: string, offset: number): number {
  return text.lastIndexOf("\n", offset - 1) + 1;
}

/**
 * Changes only one field: the value is replaced, the line removed, or a line
 * inserted in the target section. Every other byte of
 * the file stays as written. Layouts this cannot splice safely (a flow mapping,
 * a multi-line value) fall back to the Document API, which may re-format.
 */
function spliceConfigField(
  text: string,
  section: string[],
  key: string,
  field: Scalar | null,
): string | null {
  const document = parseDocument(text);
  const map = document.getIn(section, true);
  if (!isMap(map) || map.flow) return null;
  const pair = map.items.find(
    (item) => isScalar(item.key) && item.key.value === key,
  );
  const value = pair?.value;
  if (pair && isScalar(value) && value.range && isScalar(pair.key)) {
    const [from, to] = value.range;
    if (text.slice(from, to).includes("\n")) return null;
    if (field !== null)
      return `${text.slice(0, from)}${scalarText(field)}${text.slice(to)}`;
    const keyStart = pair.key.range?.[0];
    if (keyStart === undefined) return null;
    const begin = lineStart(text, keyStart);
    const newline = text.indexOf("\n", to);
    const finish = newline === -1 ? text.length : newline + 1;
    // Only a line that holds nothing but this pair (and a comment) is removed.
    if (text.slice(begin, keyStart).trim()) return null;
    return text.slice(0, begin) + text.slice(finish);
  }
  if (pair || field === null) return pair ? null : text;
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const model = map.items.find(
    (item) => isScalar(item.key) && item.key.value === "model",
  );
  if (key === "effort" && model) {
    if (!isScalar(model.key) || !isScalar(model.value)) return null;
    const keyStart = model.key.range?.[0];
    const range = model.value.range;
    if (keyStart === undefined || !range) return null;
    if (text.slice(range[0], range[1]).includes("\n")) return null;
    const indent = text.slice(lineStart(text, keyStart), keyStart);
    if (indent.trim()) return null;
    const newline = text.indexOf("\n", range[1]);
    if (newline === -1)
      return `${text}${eol}${indent}effort: ${scalarText(field)}`;
    const begin = newline + 1;
    return `${text.slice(0, begin)}${indent}effort: ${scalarText(field)}${eol}${text.slice(begin)}`;
  }
  const first = map.items[0]?.key;
  const firstStart = isScalar(first) ? first.range?.[0] : undefined;
  if (firstStart === undefined) return null;
  const begin = lineStart(text, firstStart);
  const indent = text.slice(begin, firstStart);
  if (indent.trim()) return null;
  return `${text.slice(0, begin)}${indent}${key}: ${scalarText(field)}${eol}${text.slice(begin)}`;
}

/** The alias expansions a config may use, as in loadConfig. */
const ALIAS_LIMIT = 100;

/** Set or remove the requested fields, preserving unrelated text when splicing is safe. */
export function setConfigFields(
  text: string,
  target: ConfigTarget,
  change: ConfigChange,
): string {
  const document = parseDocument(text);
  if (!document.hasIn(targetPath(target))) throw missingTarget(target);
  if (
    change.model === undefined &&
    change.effort === undefined &&
    change.home === undefined
  )
    return text;
  const rewritten = rewriteConfigFields(text, target, change);
  let spliced: string | null = text;
  for (const key of ["model", "effort", "home"] as const) {
    if (spliced !== null && change[key] !== undefined)
      spliced = spliceConfigField(
        spliced,
        targetPath(target),
        key,
        change[key],
      );
  }
  return checkedSplice(spliced, rewritten);
}

/** The splice must mean exactly what the Document edit means; otherwise the latter is used. */
function checkedSplice(spliced: string | null, rewritten: string): string {
  if (spliced !== null) {
    const meaning = (yaml: string) =>
      parseDocument(yaml).toJS({ maxAliasCount: ALIAS_LIMIT });
    try {
      if (isDeepStrictEqual(meaning(spliced), meaning(rewritten)))
        return spliced;
    } catch {
      // Unreadable either way: keep the Document edit, which validate() then judges.
    }
  }
  return rewritten;
}

/**
 * Sets the given settings, preserving unrelated text when splicing is safe. A
 * missing section is added at the end of the file, except `host`: without it
 * the user's conversation is the host.
 */
export function setSettings(text: string, change: SettingsChange): string {
  const document = parseDocument(text);
  let spliced: string | null = text;
  for (const [name, value] of Object.entries(change)) {
    const [section = "", key = ""] = name.split(".");
    if (!document.hasIn([section])) {
      if (section === "host") throw missingTarget({ kind: "host" });
      if (spliced !== null) {
        const eol = spliced.includes("\r\n") ? "\r\n" : "\n";
        const gap = spliced === "" || spliced.endsWith("\n") ? "" : eol;
        spliced += `${gap}${section}:${eol}  ${key}: ${scalarText(value)}${eol}`;
      }
    } else if (spliced !== null)
      spliced = spliceConfigField(spliced, [section], key, value);
    document.setIn([section, key], value);
  }
  return checkedSplice(spliced, document.toString({ lineWidth: 0 }));
}

/** The validated config in `text`, or null for invalid YAML, aliases past the limit or schema errors. */
function validate(text: string): FenrirConfig | null {
  const document = parseDocument(text);
  if (document.errors.length) return null;
  let input: unknown;
  try {
    input = document.toJS({ maxAliasCount: ALIAS_LIMIT });
  } catch {
    return null;
  }
  const result = configSchema.safeParse(input);
  return result.success ? (result.data as FenrirConfig) : null;
}

interface FoundConfig {
  path: string;
  legacy: boolean;
}
type EditedConfig = FoundConfig & { revision: string; text: string };

/** The valid configuration in use, unless it changed since `expectedRevision`. */
async function openConfig(
  root: string,
  expectedRevision: string,
): Promise<{ found: FoundConfig; text: string; valid: FenrirConfig }> {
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
    text = await readReplaced(found.path);
  } catch {
    throw new ConfigEditError("configMissing", 422, "Config file is missing.");
  }
  if (configRevision(text) !== expectedRevision)
    throw new ConfigEditError(
      "configConflict",
      409,
      "Config changed; reload and try again.",
    );
  const valid = validate(text);
  if (!valid)
    throw new ConfigEditError("configInvalid", 422, "Invalid config.");
  return { found, text, valid };
}

export async function editConfig(
  root: string,
  target: ConfigTarget,
  change: ConfigChange,
  options: { expectedRevision: string },
): Promise<EditedConfig> {
  const { found, text, valid } = await openConfig(
    root,
    options.expectedRevision,
  );
  const current =
    target.kind === "host"
      ? valid.host
      : Object.hasOwn(valid.roles, target.role)
        ? valid.roles[target.role]
        : undefined;
  if (!current) throw missingTarget(target);
  if (
    change.model === undefined &&
    change.effort === undefined &&
    change.home === undefined
  )
    return { ...found, revision: configRevision(text), text };
  // Each field owned by launch_args is locked, including removal of that field.
  if (
    change.model !== undefined &&
    setsModel(current.kind, current.launch_args)
  )
    throw new ConfigEditError(
      "modelInLaunchArgs",
      422,
      `This ${target.kind} sets its model in launch_args.`,
    );
  if (
    change.effort !== undefined &&
    setsEffort(current.kind, current.launch_args)
  )
    throw new ConfigEditError(
      "effortInLaunchArgs",
      422,
      `This ${target.kind} sets its effort in launch_args.`,
    );
  const checkedChange: ConfigChange = { ...change };
  if (change.home !== undefined) {
    const name = change.home?.trim() || null;
    if (target.kind === "host")
      throw new ConfigEditError(
        "unknownHome",
        422,
        "The host does not support home.",
      );
    if (name !== null) {
      try {
        if (!homeNameSchema.safeParse(name).success)
          throw new Error("Invalid home name.");
        resolveHome(await loadHomes(), current.kind, name);
      } catch {
        throw new ConfigEditError(
          "unknownHome",
          422,
          "Home is not defined for this vendor in the homes file.",
        );
      }
    }
    checkedChange.home = name;
  }
  if (change.model !== undefined && change.model !== null) {
    const checked = modelNameSchema.safeParse(change.model);
    if (!checked.success)
      throw new ConfigEditError(
        "invalidModel",
        422,
        checked.error.issues[0]?.message ?? "Invalid model.",
      );
    checkedChange.model = checked.data;
  }
  if (change.effort !== undefined && change.effort !== null) {
    const checked = effortSchema.safeParse(change.effort);
    if (!checked.success)
      throw new ConfigEditError(
        "invalidEffort",
        422,
        checked.error.issues[0]?.message ?? "Invalid effort.",
      );
    checkedChange.effort = checked.data;
  }
  const model =
    checkedChange.model === undefined ? current.model : checkedChange.model;
  const effort =
    checkedChange.effort === undefined ? current.effort : checkedChange.effort;
  if (
    effort != null &&
    (effortInModel(current.kind, model ?? undefined) ||
      effortInModel(
        current.kind,
        modelInArgs(current.kind, current.launch_args),
      ))
  )
    throw new ConfigEditError(
      "effortInModel",
      422,
      "The model's name already sets the effort level. Remove effort or choose a model without an effort suffix.",
    );
  let next: string;
  try {
    next = setConfigFields(text, target, checkedChange);
  } catch (error) {
    if (error instanceof ConfigEditError) throw error;
    throw new ConfigEditError("configInvalid", 422, "Invalid config.");
  }
  return writeConfig(found, next);
}

/** Changes settings outside roles and homes; the schema decides which values are valid. */
export async function editSettings(
  root: string,
  change: SettingsChange,
  options: { expectedRevision: string },
): Promise<EditedConfig> {
  const { found, text } = await openConfig(root, options.expectedRevision);
  let next: string;
  try {
    next = setSettings(text, change);
  } catch (error) {
    if (error instanceof ConfigEditError) throw error;
    throw new ConfigEditError("configInvalid", 422, "Invalid config.");
  }
  // The file was valid before, so only the new values can be at fault.
  if (!validate(next))
    throw new ConfigEditError(
      "invalidSetting",
      422,
      `Invalid value for ${Object.keys(change).join(", ")}.`,
    );
  return writeConfig(found, next);
}

async function writeConfig(
  found: FoundConfig,
  next: string,
): Promise<EditedConfig> {
  if (!validate(next))
    throw new ConfigEditError("configInvalid", 422, "Invalid config.");
  // Replace atomically, keeping the file's permissions. A write failure is not
  // a config error: it propagates and the caller reports it as a server error.
  const temporary = `${found.path}.${randomUUID()}.tmp`;
  const { mode } = await stat(found.path);
  try {
    await writeFile(temporary, next, { mode });
    // writeFile applies the umask; set the original permissions exactly.
    await chmod(temporary, mode & 0o7777);
    await retryTransient(() => rename(temporary, found.path));
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
  return { ...found, revision: configRevision(next), text: next };
}
