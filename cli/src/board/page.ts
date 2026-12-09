import { faviconHref } from "./brand.js";
import { BOARD_UI_CSS, BOARD_UI_JS } from "./generated/ui-bundle.js";
import type { BoardOverview, RunDetail, SpecDetail } from "./types.js";

export interface BoardSnapshot {
  overview: BoardOverview;
  runs: Record<string, RunDetail>;
  specs: Record<number, SpecDetail>;
}

export function renderBoardPage(options?: {
  snapshot?: BoardSnapshot;
}): string {
  const snapshot = options?.snapshot
    ? `<script type="application/json" id="fenrir-snapshot">${JSON.stringify(options.snapshot).replaceAll("<", "\\u003c")}</script>`
    : "";
  return `<!doctype html>
<html lang="en" data-motion="live">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>fenrir board</title><link rel="icon" href="${faviconHref()}"><style>${BOARD_UI_CSS}</style></head>
<body><div id="app"></div>${snapshot}<script>${BOARD_UI_JS}</script></body>
</html>`;
}
