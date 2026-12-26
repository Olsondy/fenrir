import { faviconHref } from "./brand.js";
import { BOARD_UI_CSS, BOARD_UI_JS } from "./generated/ui-bundle.js";
import type { BoardSnapshot } from "./types.js";

/**
 * The page's Content Security Policy. `live` is the header the board server sends; `static` is
 * the meta tag of an exported file, which talks to no server (no connect-src) and cannot set
 * frame-ancestors from a meta tag.
 */
export function boardCsp(mode: "live" | "static"): string {
  return mode === "live"
    ? "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
    : "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'";
}

export function renderBoardPage(options?: {
  snapshot?: BoardSnapshot;
  writeToken?: string;
  /** The board that serves the page, and its project. */
  board?: { id: string; project: string };
}): string {
  if (options?.writeToken) {
    if (!/^[0-9a-f]+$/.test(options.writeToken))
      throw new Error("Invalid write token.");
  }
  const { board } = options ?? {};
  if (board && !/^[0-9a-f-]+ [0-9a-f]+$/.test(`${board.id} ${board.project}`))
    throw new Error("Invalid board identity.");
  const snapshot = options?.snapshot
    ? `<script type="application/json" id="fenrir-snapshot">${JSON.stringify(options.snapshot).replaceAll("<", "\\u003c")}</script>`
    : "";
  // A file opened from disk gets no headers, so its policy is the first element in <head>.
  const csp = options?.snapshot
    ? `<meta http-equiv="Content-Security-Policy" content="${boardCsp("static")}">`
    : "";
  return `<!doctype html>
<html lang="en" data-motion="live">
<head>${csp}<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>fenrir board</title><link rel="icon" href="${faviconHref()}">${options?.writeToken && !options.snapshot ? `<meta name="fenrir-write-token" content="${options.writeToken}">` : ""}${board && !options?.snapshot ? `<meta name="fenrir-board" content="${board.id}" data-project="${board.project}">` : ""}<style>${BOARD_UI_CSS}</style></head>
<body><div id="app"></div>${snapshot}<script>${BOARD_UI_JS}</script></body>
</html>`;
}
