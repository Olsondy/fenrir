import { readFile, stat } from "node:fs/promises";
import { delimiter, dirname, extname, join, resolve } from "node:path";

export interface ResolveOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  nodePath?: string;
}

const scriptExtensions = new Set([".js", ".cjs", ".mjs"]);
const binaryExtensions = new Set([".exe", ".com"]);
const batchExtensions = new Set([".cmd", ".bat"]);
// npm (cmd-shim) and pnpm shims end with: "%dp0%\path\to\target" %*  or  "%~dp0\..." %*
const shimTarget = /"%~?dp0%?\\([^"]+)"\s*%\*/g;

async function isFile(path: string): Promise<boolean> {
  return stat(path).then(
    (entry) => entry.isFile(),
    () => false,
  );
}

function extensions(env: NodeJS.ProcessEnv): string[] {
  const value = env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD";
  return value
    .split(";")
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry.startsWith("."));
}

async function locate(
  command: string,
  env: NodeJS.ProcessEnv,
): Promise<string | null> {
  const exts = extensions(env);
  const withExtensions = (base: string) =>
    extname(base)
      ? [base, ...exts.map((ext) => base + ext)]
      : exts.map((ext) => base + ext);
  const hasDirectory = /[\\/]/.test(command);
  const directories = hasDirectory
    ? [""]
    : (env.PATH ?? env.Path ?? "").split(delimiter).filter(Boolean);
  for (const directory of directories) {
    const base = hasDirectory ? resolve(command) : join(directory, command);
    for (const candidate of withExtensions(base)) {
      if (await isFile(candidate)) return candidate;
    }
  }
  return null;
}

async function shimCommand(file: string, nodePath: string): Promise<string[]> {
  const content = await readFile(file, "utf8");
  const target = [...content.matchAll(shimTarget)].at(-1)?.[1];
  if (target) {
    const path = join(dirname(file), target);
    const ext = extname(path).toLowerCase();
    if (scriptExtensions.has(ext)) return [nodePath, path];
    if (binaryExtensions.has(ext)) return [path];
  }
  throw new Error(
    `${file} is a batch file, which cannot run without a shell. Point agents.<kind>.command at the CLI's .exe or its .js entry instead.`,
  );
}

/**
 * Turn argv into something `spawn(..., { shell: false })` can run. POSIX
 * argv is returned unchanged. On Windows, Node cannot start `.cmd` shims
 * without cmd.exe, and cmd.exe cannot carry multi-line prompts safely, so npm
 * shims are unwrapped to `node <entry>` and `.js` entries run with Node.
 * Unknown commands are returned unchanged and fail later with ENOENT.
 */
export async function resolveCommand(
  argv: readonly string[],
  options: ResolveOptions = {},
): Promise<string[]> {
  const [command, ...args] = argv;
  if (command === undefined) throw new Error("Empty command.");
  if ((options.platform ?? process.platform) !== "win32") return [...argv];
  const env = options.env ?? process.env;
  const nodePath = options.nodePath ?? process.execPath;
  const file = await locate(command, env);
  if (!file) return [...argv];
  const ext = extname(file).toLowerCase();
  if (scriptExtensions.has(ext)) return [nodePath, file, ...args];
  if (batchExtensions.has(ext))
    return [...(await shimCommand(file, nodePath)), ...args];
  return [file, ...args];
}
