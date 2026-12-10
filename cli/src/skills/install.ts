import { chmod, cp, lstat, readdir, readFile, rm } from "node:fs/promises";
import { join, relative } from "node:path";
import { bundledSkillDir, SKILL_ENTRIES } from "./paths.js";

export interface DirDiff {
  added: string[];
  removed: string[];
  changed: string[];
}

/** Every file under `root`, as sorted "/"-separated relative paths. */
async function files(root: string): Promise<string[]> {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => !entry.isDirectory())
    .map((entry) =>
      relative(root, join(entry.parentPath, entry.name)).replaceAll("\\", "/"),
    )
    .sort();
}

export async function compareDirs(
  expected: string,
  actual: string,
): Promise<DirDiff> {
  const [ef, af] = await Promise.all([files(expected), files(actual)]);
  const es = new Set(ef),
    as = new Set(af);
  const added = af.filter((p) => !es.has(p));
  const removed = ef.filter((p) => !as.has(p));
  const changed: string[] = [];
  await Promise.all(
    ef
      .filter((p) => as.has(p))
      .map(async (p) => {
        try {
          const [a, b] = await Promise.all([
            readFile(join(expected, p), "utf8"),
            readFile(join(actual, p), "utf8"),
          ]);
          if (a.replace(/\r\n/g, "\n") !== b.replace(/\r\n/g, "\n"))
            changed.push(p);
        } catch {
          changed.push(p);
        }
      }),
  );
  changed.sort();
  return { added, removed, changed };
}

export async function checkInstalledSkills(skillsDir: string): Promise<
  {
    name: string;
    dir: string;
    state: "ok" | "missing" | "differs";
    diff?: DirDiff;
  }[]
> {
  const result = [] as {
    name: string;
    dir: string;
    state: "ok" | "missing" | "differs";
    diff?: DirDiff;
  }[];
  for (const { name } of SKILL_ENTRIES) {
    const dir = join(skillsDir, name);
    try {
      const info = await lstat(dir);
      if (!info.isDirectory() || info.isSymbolicLink()) {
        result.push({
          name,
          dir,
          state: "differs",
          diff: { added: [], removed: [], changed: ["<symlink>"] },
        });
        continue;
      }
      const diff = await compareDirs(bundledSkillDir(name), dir);
      const differs =
        diff.added.length || diff.removed.length || diff.changed.length;
      result.push(
        differs
          ? { name, dir, state: "differs", diff }
          : { name, dir, state: "ok" },
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT")
        result.push({ name, dir, state: "missing" });
      else throw error;
    }
  }
  return result;
}

export async function copySkill(name: string, target: string): Promise<void> {
  await cp(bundledSkillDir(name), target, { recursive: true });
  if (process.platform !== "win32") {
    const paths = await files(target);
    await Promise.all(
      paths
        .filter((p) => p.endsWith(".sh"))
        .map((p) => chmod(join(target, p), 0o755)),
    );
  }
}

export async function replaceSkill(
  name: string,
  target: string,
): Promise<void> {
  await rm(target, { recursive: true, force: true });
  await copySkill(name, target);
}
