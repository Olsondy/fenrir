import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  bundledSkillDir,
  bundledSkillsRoot,
  SKILL_ENTRIES,
} from "../src/skills/paths.js";

describe("bundled skill paths", () => {
  it("uses repository layout in this checkout", () => {
    expect(bundledSkillsRoot().layout).toBe("repository");
    expect(bundledSkillDir("dev-sop").replace(/\\/g, "/")).toMatch(
      /skills\/dev-sop-herdr$/,
    );
  });
  it("matches install.sh skill entries", async () => {
    const source = await readFile(
      join(import.meta.dirname, "..", "..", "install.sh"),
      "utf8",
    );
    const block = source.match(/SKILLS=\(\n([\s\S]*?)\n\)/)?.[1] ?? "";
    const entries = [...block.matchAll(/"(skills\/[^:]+):([^"]+)"/g)].map(
      (m) => ({ source: m[1], name: m[2] }),
    );
    expect(entries, "Update SKILL_ENTRIES and install.sh together.").toEqual(
      SKILL_ENTRIES,
    );
  });
});
