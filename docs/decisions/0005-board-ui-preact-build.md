# ADR 0005: The board page is Preact, bundled at build time

- Status: accepted
- Date: 2026-12-09
- Amends: [ADR 0002](0002-observable-workflow-board.md) ("no frontend build step")

## Context

ADR 0002 shipped the board as one self-contained HTML page with no frontend build step. The page grew to about 1,850 lines of DOM built by hand in template strings, spread over three TypeScript files whose code ran only in the browser. That code had no type checking and no unit tests of its own, and every view re-rendered by rebuilding its subtree.

#38 replaces the left rail with a requirement-tracking board, adds a top bar, and later (part 3) an agent dock with state that must survive live updates: a collapsed or open dock, a selected task, scroll position, replay state. The UI also reads more data per card than before. Doing that by hand-building DOM would keep growing the part of the page that nothing type-checks or tests.

## Decision

- The board UI is written in Preact (TSX) under `cli/board-ui/`, type-checked by `cli/tsconfig.board-ui.json` with DOM types.
- `cli/scripts/build-board-ui.mjs` bundles it with esbuild into one script and one stylesheet. It writes them as string constants to `cli/src/board/generated/ui-bundle.ts` (git-ignored), which `page.ts` inlines. `build:ui` runs before type-check, test and build.
- `preact` and `esbuild` are dev dependencies. The published package has no new runtime dependency: the bundle is inside the built JavaScript.
- The page stays one self-contained document under the same Content-Security-Policy: no network loads, works offline. It must stay exportable as a static file (#40), so the page renderer accepts an optional embedded snapshot.
- Logic that does not need the DOM lives in pure modules (`lib/`, `flow/`) with unit tests. The page tests check the UI sources for HTML-parsing sinks instead of the final page, since the Preact runtime is part of the bundle.

## Consequences

- One build step more, and two dev dependencies to keep current.
- Type errors in the UI fail `pnpm type-check`; the graph and routing logic gain unit tests.
- Contributors edit `cli/board-ui/`, not template strings in `cli/src/board/`.
- Reversing this means hand-building the DOM again: expensive, which is why it is an ADR.
