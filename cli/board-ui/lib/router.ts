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
