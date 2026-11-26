import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseDocument } from "yaml";
import { configSchema, type FenrirConfig } from "./schema.js";

export {
  type AgentKind,
  agentKindSchema,
  configSchema,
  type FenrirConfig,
} from "./schema.js";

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

export async function loadConfig(
  projectRoot = process.cwd(),
): Promise<FenrirConfig> {
  const filePath = resolve(projectRoot, ".agents/fenrir.yaml");
  let source: string;
  try {
    source = await readFile(filePath, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    throw new ConfigError(
      filePath,
      code === "ENOENT"
        ? "Config file is missing. Create .agents/fenrir.yaml using docs/cli.md."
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
  return result.data;
}
