import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const SKILL_ENTRIES: readonly { source: string; name: string }[] = [
  { source: "skills/dev-sop-herdr", name: "dev-sop" },
  { source: "skills/fenrir", name: "fenrir" },
];

export function bundledSkillsRoot(): {
  root: string;
  layout: "repository" | "package";
} {
  const packageRoot = fileURLToPath(new URL("../../", import.meta.url));
  const repositoryRoot = join(packageRoot, "..", "skills");
  if (
    existsSync(join(packageRoot, "..", "install.sh")) &&
    existsSync(join(repositoryRoot, "fenrir", "SKILL.md"))
  )
    return { root: repositoryRoot, layout: "repository" };
  return { root: join(packageRoot, "skills"), layout: "package" };
}

export function bundledSkillDir(name: string): string {
  const { root, layout } = bundledSkillsRoot();
  if (layout === "package") return join(root, name);
  const entry = SKILL_ENTRIES.find((item) => item.name === name);
  return join(root, entry?.source.replace(/^skills[\\/]/, "") ?? name);
}
