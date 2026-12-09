import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { faviconHref, MARK_PATHS, markSvg } from "../src/board/brand.js";
import { BOARD_UI_JS } from "../src/board/generated/ui-bundle.js";
import { renderBoardPage } from "../src/board/page.js";

const asset = (name: string) =>
  readFileSync(
    fileURLToPath(new URL(`../../docs/assets/${name}`, import.meta.url)),
    "utf8",
  ).replaceAll("\r\n", "\n");

describe("brand mark", () => {
  it("keeps the README images identical to the mark in cli/src/board/brand.ts", () => {
    const fix =
      "Regenerate docs/assets/fenrir-mark*.svg from markSvg() in cli/src/board/brand.ts (#1f2328 light, #f0f6fc dark).";
    expect(asset("fenrir-mark.svg"), fix).toBe(markSvg("#1f2328"));
    expect(asset("fenrir-mark-dark.svg"), fix).toBe(markSvg("#f0f6fc"));
  });

  it("puts the mark and an inline favicon in the board page", () => {
    const page = renderBoardPage();
    expect(page).toContain(`<link rel="icon" href="${faviconHref()}">`);
    expect(faviconHref().startsWith("data:image/svg+xml,")).toBe(true);
    expect(BOARD_UI_JS).toContain(MARK_PATHS[0]);
  });
});
