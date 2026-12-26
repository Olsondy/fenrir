import { cp, mkdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// Copies the repository's skills and license into cli/ for the published package.
const cli = join(dirname(fileURLToPath(import.meta.url)), "..");
const root = join(cli, "..");
const entries = [
  [join(root, "skills", "dev-sop-herdr"), "dev-sop"],
  [join(root, "skills", "fenrir"), "fenrir"],
];
const target = join(cli, "skills");
await rm(target, { recursive: true, force: true });
await mkdir(target, { recursive: true });
for (const [source, name] of entries)
  await cp(source, join(target, name), { recursive: true });
await cp(join(root, "LICENSE"), join(cli, "LICENSE"));
