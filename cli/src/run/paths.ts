import { isAbsolute, relative, resolve, sep } from "node:path";

/**
 * Git prints `D:/repo` on Windows while Node builds `D:\repo`. Every path that
 * is stored or compared goes through here, so both forms agree.
 */
export function nativePath(path: string): string {
  return resolve(path);
}

export function samePath(a: string, b: string): boolean {
  return relative(resolve(a), resolve(b)) === "";
}

/** True when `path` is strictly inside `root`, on any platform. */
export function isInside(root: string, path: string): boolean {
  const rest = relative(resolve(root), resolve(path));
  return (
    rest !== "" &&
    rest !== ".." &&
    !rest.startsWith(`..${sep}`) &&
    !isAbsolute(rest)
  );
}

/** A configured command such as `bin/agent` or `.\bin\agent`, not a PATH name. */
export function isRelativeCommandPath(command: string): boolean {
  return /[\\/]/.test(command) && !isAbsolute(command);
}
