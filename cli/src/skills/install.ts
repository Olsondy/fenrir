import { chmod, cp, lstat, readdir, readFile, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join, relative, resolve } from "node:path";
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

export interface InstalledSkill {
  name: string;
  dir: string;
  state: "ok" | "missing" | "differs";
  diff?: DirDiff;
}

/** A directory from the environment: blank means unset, relative means from the cwd. */
function envDir(value: string | undefined, fallback: string): string {
  return value?.trim() ? resolve(value.trim()) : fallback;
}

/** Where skills are installed for all agents, and where Claude Code reads them. */
export function skillDirs(
  env: NodeJS.ProcessEnv = process.env,
  home = homedir(),
): { skillsDir: string; claudeSkillsDir: string } {
  return {
    skillsDir: envDir(env.FENRIR_SKILLS_DIR, join(home, ".agents", "skills")),
    claudeSkillsDir: envDir(
      env.FENRIR_CLAUDE_SKILLS_DIR,
      join(home, ".claude", "skills"),
    ),
  };
}

export async function checkInstalledSkills(
  skillsDir: string,
  bundled: (name: string) => string = bundledSkillDir,
): Promise<InstalledSkill[]> {
  const result: InstalledSkill[] = [];
  for (const { name } of SKILL_ENTRIES) {
    const dir = join(skillsDir, name);
    let info: Awaited<ReturnType<typeof lstat>>;
    try {
      info = await lstat(dir);
    } catch (error) {
      // Only the installed copy may be missing; a missing bundled copy is an error.
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      result.push({ name, dir, state: "missing" });
      continue;
    }
    if (!info.isDirectory() || info.isSymbolicLink()) {
      result.push({
        name,
        dir,
        state: "differs",
        diff: { added: [], removed: [], changed: ["<not a directory>"] },
      });
      continue;
    }
    const diff = await compareDirs(bundled(name), dir);
    const differs =
      diff.added.length || diff.removed.length || diff.changed.length;
    result.push(
      differs
        ? { name, dir, state: "differs", diff }
        : { name, dir, state: "ok" },
    );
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
