import { describe, expect, it } from "vitest";
import { renderBoardPage } from "../src/board/page.js";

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

  it("loads nothing from the network", () => {
    const urls = (page.match(/https?:\/\/[^\s"')]+/g) ?? []).filter(
      (url) => url !== "http://www.w3.org/2000/svg",
    );
    expect(
      urls,
      "The page is self-contained: no CDN, fonts or external scripts.",
    ).toEqual([]);
    expect(page).not.toMatch(/<script[^>]+src=|<link[^>]+href=/);
  });

  it("is one complete document with its style and script inline", () => {
    expect(page.startsWith("<!doctype html>")).toBe(true);
    expect(page).toContain("<style>");
    expect(page).toContain("<script>");
    expect(page.trimEnd().endsWith("</html>")).toBe(true);
  });
});
