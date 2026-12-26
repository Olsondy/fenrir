/** `task` is the run's task, or the spec's ticket, that the page selects. */
export type BoardRoute =
  | { kind: "home" }
  | { kind: "run"; id: string; task?: string }
  | { kind: "spec"; number: number; task?: string };
function decode(text: string): string | null {
  try {
    return decodeURIComponent(text);
  } catch {
    // An invalid escape names nothing.
    return null;
  }
}
export function parseHash(hash: string): BoardRoute {
  const match = /^#(run|spec)=([^&]*)(?:&task=([^&]+))?$/.exec(hash);
  if (!match) return { kind: "home" };
  const [, kind, name = "", rawTask = ""] = match,
    decoded = decode(rawTask),
    task = decoded ? { task: decoded } : {};
  if (kind === "spec")
    return /^[1-9]\d{0,9}$/.test(name)
      ? { kind: "spec", number: Number(name), ...task }
      : { kind: "home" };
  const id = decode(name);
  return id !== null && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(id)
    ? { kind: "run", id, ...task }
    : { kind: "home" };
}
export function routeHash(route: BoardRoute): string {
  if (route.kind === "home") return "";
  const base =
    route.kind === "run"
      ? `#run=${encodeURIComponent(route.id)}`
      : `#spec=${route.number}`;
  return route.task ? `${base}&task=${encodeURIComponent(route.task)}` : base;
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
