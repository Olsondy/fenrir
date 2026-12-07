// fenrir's mark: three claw strokes, the last one hooked back. One source for
// the board's brand panel, its favicon and the README images in docs/assets/
// (cli/test/brand.test.ts keeps those files in step with this module).

/** Paths on a 24×24 grid, drawn as round-capped strokes. */
export const MARK_PATHS = [
  "M7 4.5l-2.5 9",
  "M12.5 3.5L9.5 15",
  "M18 4.5l-3.4 12.2c-.4 1.6.6 3.3 2.4 3.3h1.5",
] as const;

const paths = MARK_PATHS.map((d) => `<path d="${d}"/>`).join("");

/** The mark as a standalone SVG document in one colour. */
export function markSvg(stroke: string, width = 1.8): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="${stroke}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>\n`;
}

/** The mark inline in the page, coloured by the surrounding text. */
export function markInline(className: string): string {
  return `<svg class="${className}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
}

/** Favicon as a data URI: dark strokes, light ones when the browser is in dark mode; thicker for 16 px. */
export function faviconHref(): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><style>path{stroke:#0a0a0a}@media (prefers-color-scheme:dark){path{stroke:#ededed}}</style><g fill="none" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">${paths}</g></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}
