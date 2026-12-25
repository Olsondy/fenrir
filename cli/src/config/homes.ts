import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, posix, win32 } from "node:path";
import { isAlias, isMap, isScalar, parseDocument, type YAMLMap } from "yaml";
import { type AgentKind, codexConfigValue, homeNameSchema } from "./schema.js";

export { homeNameSchema } from "./schema.js";

export const HOME_VARIABLES = {
  codex: "CODEX_HOME",
  claude: "CLAUDE_CONFIG_DIR",
} as const;

export type Homes = Partial<
  Record<keyof typeof HOME_VARIABLES, Record<string, string>>
>;

// Object.keys sorts integer names; retain YAML order separately from lookup.
const namesInFile = new WeakMap<Record<string, string>, string[]>();

/** Defined names in file order, including names made entirely of digits. */
export function homeNames(homes: Homes, kind: AgentKind): string[] {
  if (kind === "agy") return [];
  const entries = homes[kind];
  return entries ? [...(namesInFile.get(entries) ?? Object.keys(entries))] : [];
}

export function homesFile(
  env: NodeJS.ProcessEnv = process.env,
  home = homedir(),
): string {
  return env.FENRIR_HOMES_FILE?.trim()
    ? env.FENRIR_HOMES_FILE
    : join(home, ".fenrir", "homes.yaml");
}

/** Resolves a home path without inheriting a drive from the current directory. */
export function resolveHomePath(
  value: string,
  home: string,
  platform: NodeJS.Platform = process.platform,
): string | null {
  if (value.includes("\0")) return null;
  const paths = platform === "win32" ? win32 : posix;
  if (
    value.startsWith("~/") ||
    (platform === "win32" && value.startsWith("~\\"))
  ) {
    const relative = value.slice(2);
    // A drive-relative path (C:account) also discards the supplied home.
    if (!relative || paths.parse(relative).root !== "") return null;
    return paths.resolve(home, relative);
  }
  const absolute =
    platform === "win32"
      ? /^(?:[A-Za-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/]+)/.test(value)
      : paths.isAbsolute(value);
  return absolute ? paths.normalize(value) : null;
}

export async function loadHomes(
  env: NodeJS.ProcessEnv = process.env,
  home = homedir(),
): Promise<Homes> {
  const file = homesFile(env, home);
  const invalid = (entry: string, detail: string): Error =>
    new Error(`${file}: ${entry}: ${detail} Fix this entry in the homes file.`);
  let source: string;
  try {
    source = await readFile(file, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return {};
    throw invalid("<root>", `Cannot read homes (${code ?? "unknown error"}).`);
  }
  const document = parseDocument(source);
  if (document.errors.some((error) => error.code !== "DUPLICATE_KEY"))
    throw invalid("<root>", "Invalid YAML; check syntax and duplicate keys.");
  // YAML distinguishes scalar types; our lookup and displayed names use text.
  const checkDuplicateNames = (mapping: YAMLMap, prefix: string): void => {
    const seen = new Set<string>();
    for (const pair of mapping.items) {
      const key = isAlias(pair.key) ? pair.key.resolve(document) : pair.key;
      if (!isScalar(key)) continue;
      const name = String(key.value);
      const entry = prefix ? `${prefix}.${name}` : name;
      if (seen.has(name)) throw invalid(entry, "Duplicate entry name.");
      seen.add(name);
    }
  };
  if (isMap(document.contents)) {
    checkDuplicateNames(document.contents, "");
    for (const pair of document.contents.items) {
      const key = isAlias(pair.key) ? pair.key.resolve(document) : pair.key;
      if (isScalar(key) && isMap(pair.value))
        checkDuplicateNames(pair.value, String(key.value));
    }
  }
  if (document.errors.length)
    throw invalid("<root>", "Invalid YAML; check syntax and duplicate keys.");
  if (document.contents === null) return {};
  let input: unknown;
  let ordered: unknown;
  try {
    input = document.toJS({ maxAliasCount: 100 });
    ordered = document.toJS({ maxAliasCount: 100, mapAsMap: true });
  } catch {
    throw invalid("<root>", "Cannot expand YAML aliases; reduce alias use.");
  }
  const mapping = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" &&
    value !== null &&
    (Object.getPrototypeOf(value) === Object.prototype ||
      Object.getPrototypeOf(value) === null);
  if (!mapping(input)) throw invalid("<root>", "Expected a vendor mapping.");
  const homes: Homes = {};
  for (const [kind, entries] of Object.entries(input)) {
    if (kind !== "codex" && kind !== "claude")
      throw invalid(kind, "Unknown vendor; use codex or claude.");
    if (entries === null) continue;
    if (!mapping(entries)) throw invalid(kind, "Expected a name mapping.");
    const paths: Record<string, string> = Object.create(null);
    for (const [name, value] of Object.entries(entries)) {
      const entry = `${kind}.${name}`;
      if (!homeNameSchema.safeParse(name).success)
        throw invalid(entry, "Invalid home name.");
      const path =
        typeof value === "string" ? resolveHomePath(value, home) : null;
      if (path === null)
        throw invalid(
          entry,
          "Expected a fully absolute path, or a home prefix followed by a non-empty subpath.",
        );
      paths[name] = path;
    }
    homes[kind] = paths;
    const entriesInFile =
      ordered instanceof Map ? ordered.get(kind) : undefined;
    if (entriesInFile instanceof Map)
      namesInFile.set(paths, [...entriesInFile.keys()].map(String));
  }
  return homes;
}

/** The absolute path of a defined name; throws for an undefined name. */
export function resolveHome(
  homes: Homes,
  kind: AgentKind,
  name: string,
): string {
  if (kind !== "agy" && Object.hasOwn(homes[kind] ?? {}, name)) {
    const path = homes[kind]?.[name];
    if (path !== undefined) return path;
  }
  throw new Error(
    `Home "${name}" is not defined for ${kind}. Define it in the homes file.`,
  );
}

/** A copy of env with only this vendor's home variable changed. */
export function homeEnvironment(
  kind: AgentKind,
  path: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
  if (kind === "agy")
    throw new Error("agy does not support homes. Remove home from the role.");
  const variable = HOME_VARIABLES[kind];
  const result = { ...env };
  if (platform === "win32")
    for (const key of Object.keys(result))
      if (key.toUpperCase() === variable) delete result[key];
  result[variable] = path;
  return result;
}

/** Codex's explicit model_provider override, otherwise null. */
export function providerInArgs(
  kind: AgentKind,
  args: readonly string[],
): string | null {
  return kind === "codex"
    ? (codexConfigValue(args, "model_provider") ?? null)
    : null;
}
