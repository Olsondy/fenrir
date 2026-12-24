import {
  access,
  mkdir,
  readFile,
  rename,
  rm,
  rmdir,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { parseDocument } from "yaml";
import {
  CONFIG_PATH,
  configSchema,
  LEGACY_CONFIG_PATH,
} from "../config/index.js";
import { shadowedPacket } from "../config/roles.js";
import { isInside } from "../run/paths.js";
import { projectFile, readReplaced } from "../run/store.js";
import { bundledSkillDir } from "../skills/paths.js";

export interface MigrationPlan {
  configText: string;
  moves: { from: string; to: string }[];
  deletes: string[];
}

const ROLES_DIR = ".fenrir/roles";
const normalize = (text: string) => text.replace(/\r\n/g, "\n");

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

/** True when the project file has exactly the bundled packet's content. */
async function equalsPacket(file: string): Promise<boolean> {
  const packet = shadowedPacket(file);
  if (!packet) return false;
  const [own, bundled] = await Promise.all([
    readFile(file, "utf8"),
    readFile(join(bundledSkillDir("fenrir"), "roles", `${packet}.md`), "utf8"),
  ]);
  return normalize(own) === normalize(bundled);
}

/** A free name under .fenrir/roles/ for a moved role file. */
async function freeTarget(
  root: string,
  file: string,
  taken: Set<string>,
): Promise<string> {
  const base = basename(file);
  const stem = base.replace(/\.md$/i, "");
  let candidate = join(root, ROLES_DIR, base);
  for (let n = 2; taken.has(candidate) || (await exists(candidate)); n++)
    candidate = join(root, ROLES_DIR, `${stem}-${n}.md`);
  taken.add(candidate);
  return candidate;
}

function relativeToRoot(root: string, path: string): string {
  return relative(root, path).split(sep).join("/");
}

/** Plans the move from .agents/fenrir.yaml to .fenrir/config.yaml without writing. */
export async function planMigration(
  projectRoot: string,
): Promise<MigrationPlan> {
  const root = resolve(projectRoot);
  const legacy = join(root, LEGACY_CONFIG_PATH);
  const document = parseDocument(await readReplaced(legacy));
  if (document.errors.length)
    throw new Error(`Invalid YAML: ${document.errors[0]?.message}`);
  const parsed = configSchema.safeParse(document.toJS());
  if (!parsed.success)
    throw new Error(`Invalid config: ${parsed.error.message}`);

  const moves = new Map<string, string>();
  const deletes = new Set<string>([legacy]);
  const taken = new Set<string>();
  const rolesDir = join(root, ROLES_DIR);
  for (const [name, role] of Object.entries(parsed.data.roles)) {
    if (role.instructions === undefined) continue;
    const file = projectFile(root, role.instructions);
    // Check every file before planning, so a missing one cannot stop a half-applied move.
    if (!(await exists(file)))
      throw new Error(
        `roles.${name}.instructions: ${role.instructions} does not exist. Fix or remove that role in ${LEGACY_CONFIG_PATH} first.`,
      );
    if (await equalsPacket(file)) {
      const packet = shadowedPacket(file);
      document.deleteIn(["roles", name, "instructions"]);
      document.setIn(["roles", name, "packet"], packet);
      deletes.add(file);
      continue;
    }
    // Already where it belongs: point at it as is.
    if (isInside(rolesDir, file)) continue;
    // Several roles may share one file: move it once.
    const target = moves.get(file) ?? (await freeTarget(root, file, taken));
    moves.set(file, target);
    document.setIn(
      ["roles", name, "instructions"],
      relativeToRoot(root, target),
    );
  }
  const configText = document.toString();
  const valid = configSchema.safeParse(parseDocument(configText).toJS());
  if (!valid.success)
    throw new Error(`Migrated config is invalid: ${valid.error.message}`);
  return {
    configText,
    moves: [...moves].map(([from, to]) => ({ from, to })),
    deletes: [...deletes],
  };
}

export async function applyMigration(
  root: string,
  plan: MigrationPlan,
): Promise<void> {
  for (const move of plan.moves) {
    await mkdir(dirname(move.to), { recursive: true });
    await rename(move.from, move.to);
  }
  await mkdir(join(root, ".fenrir"), { recursive: true });
  await writeFile(join(root, CONFIG_PATH), plan.configText, "utf8");
  for (const path of plan.deletes) await rm(path, { force: true });
  // Remove fenrir's legacy directories only when nothing else is left in them.
  for (const dir of [".agents/fenrir/roles", ".agents/fenrir"])
    await rmdir(join(root, dir)).catch(() => undefined);
}
