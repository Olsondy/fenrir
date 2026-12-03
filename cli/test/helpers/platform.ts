import { delimiter } from "node:path";

export const windows = process.platform === "win32";

/**
 * Fake executables are Node scripts. POSIX runs them through their shebang;
 * Windows has no shebangs, so they carry a `.cjs` extension, which fenrir's
 * command resolution runs with Node.
 */
export function scriptName(name: string): string {
  return windows ? `${name}.cjs` : name;
}

/** Environment with `directory` first on PATH, finding `.cjs` scripts on Windows. */
export function withPath(
  directory: string,
  extra: NodeJS.ProcessEnv = {},
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  let path = "";
  for (const [key, value] of Object.entries(process.env)) {
    // Windows env keys are case-insensitive; keep a single PATH entry.
    if (key.toUpperCase() === "PATH") path = value ?? "";
    else env[key] = value;
  }
  env.PATH = `${directory}${delimiter}${path}`;
  if (windows)
    env.PATHEXT = `${process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD"};.CJS`;
  return { ...env, ...extra };
}
