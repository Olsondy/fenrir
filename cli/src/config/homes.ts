import { homedir } from "node:os";
import { posix, win32 } from "node:path";
import { type AgentKind, codexConfigValue } from "./schema.js";

export const HOME_VARIABLES = {
  codex: "CODEX_HOME",
  claude: "CLAUDE_CONFIG_DIR",
} as const;

/** The role field that names the vendor's directory, after its variable. */
export const HOME_FIELDS = {
  codex: "codex_home",
  claude: "claude_config_dir",
} as const;

interface RoleHomes {
  kind: AgentKind;
  codex_home?: string | undefined;
  claude_config_dir?: string | undefined;
}

/** The directory a role sets, as written; undefined for the CLI's own default. */
export function roleHome(role: RoleHomes): string | undefined {
  return role.kind === "agy" ? undefined : role[HOME_FIELDS[role.kind]];
}

/** What is shown instead of the path: the directory's own name. */
export function homeLabel(path: string): string {
  return (
    path
      .split(/[\\/]+/)
      .filter(Boolean)
      .at(-1) ?? path
  );
}

/** Resolves a home path without inheriting a drive from the current directory. */
export function resolveHomePath(
  value: string,
  home: string = homedir(),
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

/** A copy of env with only this vendor's home variable changed. */
export function homeEnvironment(
  kind: AgentKind,
  path: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
  if (kind === "agy") throw new Error("agy has no setting for its directory.");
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
