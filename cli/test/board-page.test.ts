import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BOARD_UI_CSS, BOARD_UI_JS } from "../src/board/generated/ui-bundle.js";
import { boardCsp, renderBoardPage } from "../src/board/page.js";
import { BOARD_STRINGS } from "../src/board/strings.js";
import type { BoardSnapshot } from "../src/board/types.js";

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
  it("gives length styles a unit (Preact 11 adds none to numbers)", () => {
    const lengths =
      /\b(width|height|top|left|right|bottom|margin\w*|padding\w*|fontSize|gap|inset)\s*:\s*([^,}\n]+)/g;
    const offenders = files(root)
      .filter((file) => file.endsWith(".tsx"))
      .flatMap((file) =>
        [
          ...readFileSync(file, "utf8").matchAll(/style=\{\{([\s\S]*?)\}\}/g),
        ].flatMap((block) => {
          const body = block[1] ?? "";
          // Shorthand ({ width, height }) passes the bare number too.
          const shorthand = [
            ...body.matchAll(
              /(?:^|[,{])\s*(width|height|top|left|right|bottom|fontSize|gap)\s*(?=,|$)/g,
            ),
          ].map((prop) => `${file}: ${prop[1]} (shorthand)`);
          const typed = [...body.matchAll(lengths)]
            .filter((prop) => !/^\s*[`"']/.test(prop[2] ?? ""))
            .map((prop) => `${file}: ${prop[0]}`);
          return [...shorthand, ...typed];
        }),
      );
    expect(
      offenders,
      "write the length as a px string, not a bare number",
    ).toEqual([]);
  });
  it("uses every class of the run page stylesheet", () => {
    const css = readFileSync(join(root, "styles", "run.css"), "utf8").replace(
      /\/\*[\s\S]*?\*\//g,
      "",
    );
    const classes = new Set(
      [...css.matchAll(/([^{}]+)\{/g)]
        .flatMap((rule) => [...(rule[1] ?? "").matchAll(/\.([\w-]+)/g)])
        .map((match) => match[1] ?? ""),
    );
    const source = files(root)
      .filter((file) => file.endsWith(".tsx"))
      .map((file) => readFileSync(file, "utf8"))
      .join("\n");
    expect(
      [...classes].filter((name) => !source.includes(name)),
      "run.css styles a class the markup never uses",
    ).toEqual([]);
  });
  it("keeps the state classes of the models panel free of global styles", () => {
    const read = (file: string) =>
      readFileSync(join(root, "styles", file), "utf8").replace(
        /\/\*[\s\S]*?\*\//g,
        "",
      );
    // `.rm-note.err`: a bare `.err` rule elsewhere would reach the panel too.
    const states = new Set(
      [...read("models.css").matchAll(/\.rm-[\w-]+\.([\w-]+)/g)].map(
        (match) => match[1] ?? "",
      ),
    );
    expect(states.size).toBeGreaterThan(0);
    const global = new Set(
      readdirSync(join(root, "styles"))
        .filter((file) => file.endsWith(".css") && file !== "models.css")
        .flatMap((file) => [
          ...read(file).matchAll(/(?:^|[},])\s*\.([\w-]+)\s*(?=[,{])/g),
        ])
        .map((match) => match[1] ?? ""),
    );
    expect(
      [...states].filter((name) => global.has(name)),
      "rename the class in models.css and RoleModels.tsx",
    ).toEqual([]);
  });
  it("keeps stylesheet graph classes represented in TSX", () => {
    const css = readFileSync(
      join(import.meta.dirname, "..", "board-ui", "styles", "base.css"),
      "utf8",
    );
    const classes = [
      ...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{/g),
    ]
      .flatMap((rule) => (rule[1] ?? "").split(","))
      .filter(
        (selector) =>
          /^\s*\.(node|edge|arc|lane|feed|caption|badge|bar)[\w-]*/.test(
            selector,
          ) || /\.body\.fx-|\.node.*\.ring/.test(selector),
      )
      .flatMap((selector) =>
        [...selector.matchAll(/\.([\w-]+)/g)].map((match) => match[1] ?? ""),
      );
    const source = files(root)
      .filter((file) => file.endsWith(".tsx"))
      .map((file) => readFileSync(file, "utf8"))
      .join("\n");
    // Effect classes are assembled dynamically by effectAttrs in flow/effects.ts.
    const dynamicEffects = new Set([
      "fx-enter",
      "fx-done",
      "fx-fail",
      "fx-tag",
      "fx-arc",
    ]);
    expect(
      [...new Set(classes)].filter(
        (name) => !source.includes(name) && !dynamicEffects.has(name),
      ),
      "Missing classes from graph, lane, feed or caption selectors",
    ).toEqual([]);
  });
  it("makes SVG elements focusable with lowercase tabindex", () => {
    // SVG attributes are case-sensitive: tabIndex on an SVG element is ignored.
    const offenders = files(root)
      .filter((file) => file.endsWith(".tsx"))
      .filter((file) =>
        /<(g|svg|path|rect|circle|text)\b[^>]*\btabIndex=/s.test(
          readFileSync(file, "utf8"),
        ),
      );
    expect(offenders, "use {...{ tabindex: 0 }} on SVG elements").toEqual([]);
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
  it("states the static policy first in <head> of a snapshot page only", () => {
    const snapshot = {
      overview: { project: "example" },
      runs: {},
      specs: {},
    } as unknown as BoardSnapshot;
    const html = renderBoardPage({ snapshot });
    const meta = `<meta http-equiv="Content-Security-Policy" content="${boardCsp("static")}">`;
    expect(html).toContain(`<head>${meta}`);
    expect(html.indexOf(meta)).toBeLessThan(html.indexOf("<style>"));
    expect(html.indexOf(meta)).toBeLessThan(html.indexOf("<script"));
    expect(html.indexOf(meta)).toBeLessThan(html.indexOf("<link"));
    expect(boardCsp("static")).toBe(
      "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'",
    );
    expect(page).not.toContain("Content-Security-Policy");
    expect(renderBoardPage({ writeToken: "ab" })).not.toContain(
      "Content-Security-Policy",
    );
  });
});
