import { describe, expect, it } from "vitest";
import { BOARD_UI_CSS, BOARD_UI_JS } from "../src/board/generated/ui-bundle.js";
import { renderBoardPage } from "../src/board/page.js";
import { BOARD_STRINGS } from "../src/board/strings.js";
import {
  phaseSchema,
  taskStatusSchema,
  taskVerdictSchema,
} from "../src/events/schema.js";

// Run data (agent messages, commands, file names, task titles) is untrusted
// text. The page must only render it through DOM APIs and textContent, and must
// not load anything from the network.
describe("board page", () => {
  const page = renderBoardPage();

  it("renders run data without HTML parsing sinks", () => {
    const sinks = [
      "innerHTML",
      "outerHTML",
      "insertAdjacentHTML",
      "document.write",
      "eval(",
      "new Function",
    ];
    const found = sinks.filter((sink) => page.includes(sink));
    expect(
      found,
      "Render run data with DOM APIs and textContent (see h() in cli/src/board/page.ts), never with an HTML parser.",
    ).toEqual([]);
  });

  it("replaces children only through put(), which never shows null as text", () => {
    const direct = page
      .split("\n")
      .filter((line) => line.includes("replaceChildren(")).length;
    expect(
      direct,
      "Use put(el, ...children) instead of el.replaceChildren(...): a null child would render as the text 'null'.",
    ).toBe(1);
  });

  it("loads nothing from the network", () => {
    const urls = (page.match(/https?:\/\/[^\s"')]+/g) ?? []).filter(
      (url) => url !== "http://www.w3.org/2000/svg",
    );
    expect(
      urls,
      "The page is self-contained: no CDN, fonts or external scripts.",
    ).toEqual([]);
    // The favicon is the only link, and it is inline.
    expect(page).not.toMatch(/<script[^>]+src=|<link[^>]+href="(?!data:)/);
  });

  it("has every UI text in both languages, including every status and phase", () => {
    const keys = (lang: "en" | "zh") => Object.keys(BOARD_STRINGS[lang]).sort();
    expect(
      keys("zh"),
      "Add the missing key to both languages in cli/src/board/strings.ts.",
    ).toEqual(keys("en"));
    const used = [...page.matchAll(/\btr\("([^"]+)"/g)].map(
      (match) => match[1] ?? "",
    );
    const labelled = [
      ...phaseSchema.options.map((phase) => `phase.${phase}`),
      ...taskStatusSchema.options.map((status) => `task.${status}`),
      ...["waiting-user", "active", "failed", "done", "idle"].map(
        (status) => `run.${status}`,
      ),
      ...["starting", "running", "succeeded", "failed"].map(
        (status) => `lane.${status}`,
      ),
      ...["command", "file_change", "tool", "message"].map(
        (kind) => `verb.${kind}`,
      ),
      ...["command", "file_change", "tool", "message"].map(
        (kind) => `kind.${kind}`,
      ),
      ...["started", "completed", "failed"].map((state) => `state.${state}`),
      ...taskVerdictSchema.options.map((verdict) => `verdict.${verdict}`),
      ...["returned", "passed"].map((edge) => `edge.${edge}`),
      ...["user", "host"].map((owner) => `owner.${owner}`),
      // Codes of BoardMessage the server sends (model.ts warnings, tracker errors).
      ...[
        "malformedLines",
        "runJsonError",
        "noExitEvent",
        "trackerRateLimited",
        "trackerNetwork",
        "trackerApi",
      ].map((code) => `msg.${code}`),
      // Tracker states (TrackerState in types.ts) and their fixes, marker kinds, ticket lanes.
      ...[
        "loading",
        "synced",
        "not-github",
        "gh-missing",
        "gh-unauthenticated",
        "error",
      ].map((state) => `tracker.${state}`),
      ...["not-github", "gh-missing", "gh-unauthenticated", "error"].map(
        (state) => `fix.${state}`,
      ),
      ...[
        "dispatch",
        "report",
        "review",
        "gate",
        "merge",
        "notify",
        "consolidated",
      ].map((kind) => `marker.${kind}`),
      ...["noRole", "unassigned", "direct"].map((lane) => `lane.${lane}`),
      "langName",
      "langTag",
    ];
    const missing = [...used, ...labelled].filter(
      (key) => !(key in BOARD_STRINGS.en),
    );
    expect(
      missing,
      "Add the key to both languages in cli/src/board/strings.ts.",
    ).toEqual([]);
  });

  it("starts every transition at its age, also on the children it animates", () => {
    // fxAttrs() puts an effect's age in --fx-delay on the element carrying the
    // fx- class; a rebuilt view must continue the animation, not restart it.
    const rules =
      page.match(/[^{}\n]*\.fx-[\w-]+[^{}]*\{[^}]*animation:[^}]*\}/g) ?? [];
    expect(rules.length).toBeGreaterThan(0);
    const restarting = rules.filter((rule) => !rule.includes("var(--fx-delay"));
    expect(
      restarting,
      "Give every .fx-* animation the delay var(--fx-delay, 0s): animation-delay does not inherit, so a child animated by an effect would restart on every re-render.",
    ).toEqual([]);
  });

  it("is one complete document with its style and script inline", () => {
    expect(page.startsWith("<!doctype html>")).toBe(true);
    expect(page).toContain("<style>");
    expect(page).toContain("<script>");
    expect(page.trimEnd().endsWith("</html>")).toBe(true);
  });

  it("bundles the UI without text that closes its inline element", () => {
    expect(BOARD_UI_JS.length).toBeGreaterThan(0);
    expect(BOARD_UI_JS).not.toMatch(/<\/script/i);
    expect(BOARD_UI_CSS).not.toMatch(/<\/style/i);
  });
});
