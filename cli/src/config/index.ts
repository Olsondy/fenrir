import { access } from "node:fs/promises";
import { resolve } from "node:path";
import { parseDocument } from "yaml";
import { readReplaced } from "../run/store.js";
import { configSchema, type FenrirConfig } from "./schema.js";

export {
  type ConfigChange,
  ConfigEditError,
  type ConfigTarget,
  configRevision,
  editConfig,
  editSettings,
  setConfigFields,
  setSettings,
} from "./edit.js";
export {
  HOME_VARIABLES,
  type Homes,
  homeEnvironment,
  homeNameSchema,
  homeNames,
  homesFile,
  loadHomes,
  providerInArgs,
  resolveHome,
} from "./homes.js";
export {
  type AgentKind,
  agentKindSchema,
  BUILTIN_ROLE_PACKETS,
  type BuiltinRolePacket,
  configSchema,
  configuredEffort,
  configuredModel,
  EFFORT_LEVELS,
  effortInArgs,
  effortInModel,
  effortSchema,
  type FenrirConfig,
  type HostConfig,
  modelInArgs,
  modelNameSchema,
  setsEffort,
  setsModel,
} from "./schema.js";

export {
  SETTING_KEYS,
  SETTING_RANGES,
  type SettingKey,
  type SettingsChange,
} from "./settings.js";

export class ConfigError extends Error {
  constructor(
    public readonly filePath: string,
    detail: string,
    options?: ErrorOptions,
  ) {
    super(`${filePath}: ${detail}`, options);
    this.name = "ConfigError";
  }
}

export const CONFIG_PATH = ".fenrir/config.yaml";
export const LEGACY_CONFIG_PATH = ".agents/fenrir.yaml";

export async function configExists(path: string): Promise<boolean> {
  try {
    await readReplaced(path, {
      read: async (candidate) => {
        await access(candidate);
        return "";
      },
    });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw new ConfigError(
      path,
      `Cannot read config (${(error as NodeJS.ErrnoException).code ?? "unknown error"}). Check that the file is readable.`,
      { cause: error },
    );
  }
}

export async function findConfig(
  projectRoot = process.cwd(),
): Promise<{ path: string; legacy: boolean }> {
  const next = resolve(projectRoot, CONFIG_PATH);
  const legacy = resolve(projectRoot, LEGACY_CONFIG_PATH);
  const [hasNext, hasLegacy] = await Promise.all([
    configExists(next),
    configExists(legacy),
  ]);
  if (hasNext && hasLegacy)
    throw new ConfigError(
      next,
      `Both ${CONFIG_PATH} and ${LEGACY_CONFIG_PATH} exist. Keep ${CONFIG_PATH} and delete ${LEGACY_CONFIG_PATH}.`,
    );
  if (hasNext) return { path: next, legacy: false };
  if (hasLegacy) return { path: legacy, legacy: true };
  throw new ConfigError(
    next,
    `Config file is missing. Run fenrir setup to create ${CONFIG_PATH}, or write it using docs/cli.md.`,
  );
}

export interface LoadedConfig {
  config: FenrirConfig;
  path: string;
  legacy: boolean;
}

export async function loadConfig(
  projectRoot = process.cwd(),
): Promise<FenrirConfig> {
  return (await loadConfigWithMeta(projectRoot)).config;
}

export async function loadConfigWithMeta(
  projectRoot = process.cwd(),
): Promise<LoadedConfig> {
  const { path: filePath, legacy } = await findConfig(projectRoot);
  let source: string;
  try {
    source = await readReplaced(filePath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    throw new ConfigError(
      filePath,
      code === "ENOENT"
        ? `Config file is missing. Run fenrir setup to create ${CONFIG_PATH}, or write it using docs/cli.md.`
        : `Cannot read config (${code ?? "unknown error"}). Check that the file is readable.`,
      { cause: error },
    );
  }

  const document = parseDocument(source);
  const syntaxError = document.errors[0];
  if (syntaxError) {
    const position = syntaxError.linePos?.[0];
    throw new ConfigError(
      filePath,
      `Invalid YAML (${syntaxError.code}${position ? ` at line ${position.line}, column ${position.col}` : ""}). Fix the YAML syntax and duplicate keys.`,
      { cause: syntaxError },
    );
  }

  let input: unknown;
  try {
    input = document.toJS({ maxAliasCount: 100 });
  } catch (error) {
    throw new ConfigError(
      filePath,
      "Cannot expand YAML aliases. Reduce alias use in the config.",
      {
        cause: error,
      },
    );
  }
  const result = configSchema.safeParse(input);
  if (!result.success) {
    const details = result.error.issues.map(
      (issue) => `  ${issue.path.join(".") || "<root>"}: ${issue.message}`,
    );
    throw new ConfigError(
      filePath,
      `Invalid config:\n${details.join("\n")}\nFix the fields above using the schema in docs/cli.md.`,
    );
  }
  return { config: result.data as FenrirConfig, path: filePath, legacy };
}
