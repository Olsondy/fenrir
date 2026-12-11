export type BoardRoute =
  | { kind: "home" }
  | { kind: "run"; id: string }
  | { kind: "spec"; number: number };
export function parseHash(hash: string): BoardRoute {
  const spec = /^#spec=([1-9]\d{0,9})$/.exec(hash);
  if (spec) return { kind: "spec", number: Number(spec[1]) };
  if (hash.startsWith("#run=")) {
    try {
      const id = decodeURIComponent(hash.slice(5));
      if (/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(id))
        return { kind: "run", id };
    } catch {
      /* Invalid escape. */
    }
  }
  return { kind: "home" };
}
export function routeHash(route: BoardRoute): string {
  return route.kind === "home"
    ? ""
    : route.kind === "run"
      ? `#run=${encodeURIComponent(route.id)}`
      : `#spec=${route.number}`;
}
/**
 * The page to open first: the address's hash, else the page a static export was asked to open
 * on. Any `#`, even a bare one left by going home, counts as a hash, so a reload stays put.
 */
export function initialRoute(href: string, start?: BoardRoute): BoardRoute {
  const at = href.indexOf("#");
  if (at === -1) return start ?? { kind: "home" };
  return parseHash(href.slice(at));
}
