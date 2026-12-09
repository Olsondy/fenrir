import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BOARD_UI_CSS, BOARD_UI_JS } from "../src/board/generated/ui-bundle.js";
import { type BoardSnapshot, renderBoardPage } from "../src/board/page.js";
import { BOARD_STRINGS } from "../src/board/strings.js";

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((item) =>
    item.isDirectory()
      ? files(join(dir, item.name))
      : /\.tsx?$/.test(item.name)
        ? [join(dir, item.name)]
        : [],
  );
}
const root = join(import.meta.dirname, "..", "board-ui");
const sources = files(root).map((file) => readFileSync(file, "utf8"));
describe("board page", () => {
  const page = renderBoardPage();
  it("does not use HTML parsing sinks in UI sources", () => {
    const forbidden = [
      "dangerouslySetInnerHTML",
      "innerHTML",
      "outerHTML",
      "insertAdjacentHTML",
      "document.write",
      "eval(",
      "new Function",
    ];
    expect(
      forbidden.filter((sink) =>
        sources.some((source) => source.includes(sink)),
      ),
    ).toEqual([]);
  });
  it("keeps UI translations in both languages", () => {
    expect(Object.keys(BOARD_STRINGS.zh).sort()).toEqual(
      Object.keys(BOARD_STRINGS.en).sort(),
    );
    const keys = sources.flatMap((source) =>
      [...source.matchAll(/\bt\("([^"]+)"/g)].map((match) => match[1] ?? ""),
    );
    expect(
      keys.filter(
        (key) => !(key in BOARD_STRINGS.en) || !(key in BOARD_STRINGS.zh),
      ),
    ).toEqual([]);
  });
  it("does not load external assets", () => {
    // XML namespace identifiers (SVG, MathML, XHTML in the Preact runtime) are names, not
    // loads; GitHub issue and repository links open in a new tab and load nothing here.
    const urls = (page.match(/https?:\/\/[^\s"')]+/g) ?? []).filter(
      (url) =>
        !/^http:\/\/www\.w3\.org\/\d{4}\/[\w/]+$/.test(url) &&
        !url.startsWith("https://github.com/"),
    );
    expect(urls).toEqual([]);
    expect(page).not.toMatch(/url\(\s*["']?https?:|@import/i);
    expect(page).not.toMatch(/<script[^>]+src=|<link[^>]+href="(?!data:)/);
  });
  it("keeps effect delays in the stylesheet", () => {
    const css = readdirSync(join(root, "styles"))
      .filter((f) => f.endsWith(".css"))
      .map((f) => readFileSync(join(root, "styles", f), "utf8"))
      .join("\n");
    const rules =
      css.match(/[^{}\n]*\.fx-[\w-]+[^{}]*\{[^}]*animation:[^}]*\}/g) ?? [];
    expect(rules.length).toBeGreaterThan(0);
    expect(rules.filter((rule) => !rule.includes("var(--fx-delay"))).toEqual(
      [],
    );
  });
  it("renders a single inline document", () => {
    expect(page.startsWith("<!doctype html>")).toBe(true);
    expect(page.match(/<html\b/g)).toHaveLength(1);
    expect(page).toContain("<style>");
    expect(page).toContain("<script>");
    expect(page.trimEnd().endsWith("</html>")).toBe(true);
    expect(BOARD_UI_JS).not.toMatch(/<\/script/i);
    expect(BOARD_UI_CSS).not.toMatch(/<\/style/i);
  });
  it("escapes snapshot titles without changing their values", () => {
    const snapshot = {
      overview: { project: "</script><html>" },
      runs: {},
      specs: {},
    } as unknown as BoardSnapshot;
    const html = renderBoardPage({ snapshot });
    const embedded = html.match(
      /<script type="application\/json" id="fenrir-snapshot">(.*?)<\/script>/,
    )?.[1];
    expect(embedded).toBeDefined();
    expect(JSON.parse(embedded ?? "")).toEqual(snapshot);
    expect(html.match(/<html\b/g)).toHaveLength(1);
  });
});
