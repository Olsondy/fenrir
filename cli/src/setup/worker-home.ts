import { chmod, copyFile, mkdir, rmdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { HOME_VARIABLES } from "../config/homes.js";

/** The agents whose directory can be changed. */
export type HomeKind = keyof typeof HOME_VARIABLES;

const VENDORS = {
  codex: { directory: ".codex", settings: "config.toml", login: "codex login" },
  claude: {
    directory: ".claude",
    settings: "settings.json",
    login: "claude auth login",
  },
} as const;

/** The vendor's own directory, as shown to the user. */
export function ownDirectory(kind: HomeKind): string {
  return `~/${VENDORS[kind].directory}`;
}

/** What `fenrir setup --separate-sessions` writes into the worker's role. */
export function workerHome(kind: HomeKind): string {
  return `~/.fenrir/${kind}-worker`;
}

/** The command that logs the vendor's CLI in there, for the platform's usual shell. */
export function loginCommand(
  kind: HomeKind,
  path: string,
  platform: NodeJS.Platform,
): string {
  const variable = HOME_VARIABLES[kind];
  const value = `"${path.replace(/^~[\\/]/, "$HOME/")}"`;
  const { login } = VENDORS[kind];
  return platform === "win32"
    ? `$env:${variable} = ${value}; ${login}; Remove-Item Env:${variable}`
    : `${variable}=${value} ${login}`;
}

export interface PreparedHome {
  /** False when the directory was there already; it is then left as it is. */
  created: boolean;
  /** The settings file copied from the user's own directory, if there was one. */
  copied: string | null;
}

/**
 * Creates the worker's directory with a copy of the user's settings, so that it
 * starts with the same provider and model. The login is not copied: two copies
 * of one login can invalidate each other when a token is renewed.
 */
export async function prepareWorkerHome(
  kind: HomeKind,
  directory: string,
  home: string,
  env: NodeJS.ProcessEnv,
): Promise<PreparedHome> {
  await mkdir(dirname(directory), { recursive: true });
  try {
    await mkdir(directory, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST")
      return { created: false, copied: null };
    throw error;
  }
  const vendor = VENDORS[kind];
  const own = env[HOME_VARIABLES[kind]]?.trim() || join(home, vendor.directory);
  const target = join(directory, vendor.settings);
  try {
    await copyFile(join(own, vendor.settings), target);
    // Settings can hold a provider's token.
    await chmod(target, 0o600);
    return { created: true, copied: vendor.settings };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      return { created: true, copied: null };
    // Without this, a second try would take the empty directory for a finished one.
    await rmdir(directory).catch(() => {});
    throw error;
  }
}
