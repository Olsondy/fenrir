import type {
  BoardTask,
  RunDetail,
  SpecDetail,
} from "../../src/board/types.js";
import type { Translate } from "../lib/i18n.js";
export const GEO = { W: 212, H: 60, CX: 64, RY: 14, PAD: 34, LEFT: 48, TOP: 8 };
export function byOrder(tasks: BoardTask[]): BoardTask[] {
  return tasks.slice().sort((a, b) => a.order - b.order);
}
export function owners(tasks: BoardTask[]): string[] {
  const out: string[] = [];
  for (const o of ["user", "host"])
    if (tasks.some((t) => t.owner === o)) out.push(o);
  for (const t of byOrder(tasks)) if (!out.includes(t.owner)) out.push(t.owner);
  return out;
}
export function ticketLanes(d: SpecDetail, tasks: BoardTask[]): string[] {
  const rank = (k: string) => (k === "" ? (d.lanes_by === "group" ? 0 : 2) : 1);
  return [...new Set(tasks.map((t) => t.owner))].sort(
    (a, b) =>
      rank(a) - rank(b) || a.localeCompare(b, undefined, { numeric: true }),
  );
}
export function ticketLaneName(
  d: SpecDetail,
  key: string,
  t: Translate,
): string {
  return key
    ? d.lane_labels[key] || key
    : d.lanes_by === "role"
      ? t("lane.noRole")
      : d.lanes_by === "assignee"
        ? t("lane.unassigned")
        : `#${d.spec.number} · ${t("lane.direct")}`;
}
export function depthOf(tasks: BoardTask[]): Map<string, number> {
  const byId = new Map(tasks.map((t) => [t.id, t])),
    depth = new Map<string, number>();
  function visit(t: BoardTask, path: Set<string>): number {
    const known = depth.get(t.id);
    if (known !== undefined) return known;
    if (path.has(t.id)) return 0;
    path.add(t.id);
    const d = t.after.reduce((m, id) => {
      const dep = byId.get(id);
      return dep ? Math.max(m, visit(dep, path) + 1) : m;
    }, 0);
    depth.set(t.id, d);
    return d;
  }
  for (const t of tasks) visit(t, new Set());
  return depth;
}
export function layout(
  tasks: BoardTask[],
  d?: RunDetail,
): {
  pos: Map<string, { x: number; y: number }>;
  laneOwners: string[];
  laneY: Map<string, number>;
  rows: Map<string, number>;
  width: number;
  height: number;
} {
  const { W, H, CX, RY, PAD, LEFT, TOP } = GEO,
    depth = depthOf(tasks),
    laneOwners =
      d && "lane_labels" in d
        ? ticketLanes(d as SpecDetail, tasks)
        : owners(tasks),
    cell = new Map<string, BoardTask[]>();
  for (const t of byOrder(tasks)) {
    const key = `${t.owner}|${depth.get(t.id)}`;
    cell.set(key, [...(cell.get(key) ?? []), t]);
  }
  const rows = new Map(
    laneOwners.map((o) => [
      o,
      Math.max(
        1,
        ...[...cell.entries()]
          .filter(([k]) => k.startsWith(`${o}|`))
          .map(([, v]) => v.length),
      ),
    ]),
  );
  const cols = tasks.length
      ? Math.max(...tasks.map((t) => depth.get(t.id) ?? 0)) + 1
      : 0,
    pos = new Map<string, { x: number; y: number }>(),
    laneY = new Map<string, number>();
  let y = TOP;
  for (const o of laneOwners) {
    laneY.set(o, y);
    for (const [k, list] of cell) {
      if (!k.startsWith(`${o}|`)) continue;
      const col = Number(k.slice(o.length + 1));
      list.forEach((t, i) => {
        pos.set(t.id, {
          x: LEFT + 16 + col * (W + CX),
          y: y + PAD + i * (H + RY),
        });
      });
    }
    y += PAD + (rows.get(o) ?? 1) * (H + RY) + 10;
  }
  return {
    pos,
    laneOwners,
    laneY,
    rows,
    width: LEFT * 2 + 32 + cols * (W + CX) - CX,
    height: y + 8,
  };
}
type Point = { x: number; y: number };
/** Each inner point with its neighbours. */
function corners(
  pts: [number, number][],
): [[number, number], [number, number], [number, number]][] {
  return pts.slice(1, -1).flatMap((point, k) => {
    const before = pts[k],
      after = pts[k + 2];
    return before && after ? [[before, point, after]] : [];
  });
}
function roundPath(pts: [number, number][], r: number): string {
  let d = `M${pts[0]?.[0]},${pts[0]?.[1]}`;
  for (const [[px, py], [cx, cy], [nx, ny]] of corners(pts)) {
    const l1 = Math.hypot(cx - px, cy - py),
      l2 = Math.hypot(nx - cx, ny - cy),
      rad = Math.min(r, l1 / 2, l2 / 2);
    if (!rad) {
      d += ` L${cx},${cy}`;
      continue;
    }
    d += ` L${cx - ((cx - px) / l1) * rad},${cy - ((cy - py) / l1) * rad} Q${cx},${cy} ${cx + ((nx - cx) / l2) * rad},${cy + ((ny - cy) / l2) * rad}`;
  }
  const last = pts.at(-1);
  return last ? `${d} L${last[0]},${last[1]}` : d;
}
export function edgeGeometry(
  a: Point,
  b: Point,
): { d: string; tx: number; ty: number } {
  const { W, H, CX } = GEO,
    x1 = a.x + W,
    y1 = a.y + H / 2,
    x2 = b.x - 2,
    y2 = b.y + H / 2,
    mx = x1 + CX / 2;
  return {
    d:
      y1 === y2
        ? `M${x1},${y1} H${x2}`
        : roundPath(
            [
              [x1, y1],
              [mx, y1],
              [mx, y2],
              [x2, y2],
            ],
            10,
          ),
    tx: mx + 6,
    ty: y1 === y2 ? y1 - 14 : (y1 + y2) / 2,
  };
}
export function arcGeometry(a: Point, b: Point): string {
  const { W, H, CX } = GEO,
    gap = a.x - CX / 2 + 8,
    below = Math.max(a.y, b.y) + H + 12;
  return roundPath(
    [
      [a.x, a.y + H / 2],
      [gap, a.y + H / 2],
      [gap, below],
      [b.x + W / 2, below],
      [b.x + W / 2, b.y + H + 2],
    ],
    10,
  );
}
/** A line's path for its moving ring: it comes out from under one node and goes in under the next. */
function underNodes(
  d: string,
  start: [number, number],
  end: [number, number],
): string {
  return `M${start[0]},${start[1]} L${d.slice(1)} L${end[0]},${end[1]}`;
}
function pathLength(d: string): number {
  let length = 0,
    x = 0,
    y = 0;
  for (const [, command, px, py] of d.matchAll(
    /([MH]?)(-?[\d.]+)(?:,(-?[\d.]+))?/g,
  )) {
    const nx = Number(px),
      ny = py === undefined ? y : Number(py);
    if (command !== "M") length += Math.hypot(nx - x, ny - y);
    x = nx;
    y = ny;
  }
  return length;
}
export interface FlowRing {
  d: string;
  /** Distance on the path at the start of a loop; below 0 the ring still waits under its node. */
  from: number;
  length: number;
  /** Seconds. */
  duration: number;
}
/**
 * One ring per line into a task. All arrive together at the same speed, so on a stretch that the
 * lines share they are one ring.
 */
export function flowRings(from: Point[], to: Point): FlowRing[] {
  const { W, H } = GEO,
    inside = 14,
    lines = from.map((a) => {
      const d = underNodes(
        edgeGeometry(a, to).d,
        [a.x + W - inside, a.y + H / 2],
        [to.x + inside, to.y + H / 2],
      );
      return { d, length: pathLength(d) };
    });
  return alignRings(lines);
}
export function arcRing(a: Point, b: Point): FlowRing[] {
  const { W, H } = GEO,
    d = underNodes(
      arcGeometry(a, b),
      [a.x + 14, a.y + H / 2],
      [b.x + W / 2, b.y + H - 14],
    );
  return alignRings([{ d, length: pathLength(d) }]);
}
function alignRings(lines: { d: string; length: number }[]): FlowRing[] {
  const longest = Math.max(0, ...lines.map((line) => line.length)),
    duration = Math.min(4, Math.max(1.6, longest / 140));
  return lines.map((line) => ({
    ...line,
    from: line.length - longest,
    duration,
  }));
}
/** Whether the run is at this task now: someone works on it, or it waits for the user. */
export function inProgress(t: BoardTask): boolean {
  return ["running", "waiting-user", "checking", "rework"].includes(t.status);
}
export function lastFailed(t: BoardTask): boolean {
  return t.attempts.at(-1)?.status === "failed" && t.status === "checking";
}
export function judgedSince(d: RunDetail): Map<string, string> {
  const since = new Map<string, string>();
  for (const l of d.lanes)
    if (l.task && (since.get(l.task) ?? "") < l.dispatched_at)
      since.set(l.task, l.dispatched_at);
  return since;
}
export function edgeState(
  src: BoardTask,
  dst: BoardTask,
  since: Map<string, string>,
): string {
  const from = since.get(src.id) || src.verdict_at;
  if (
    !src.ticket &&
    src.status === "done" &&
    src.verdict &&
    from &&
    dst.created_at >= from
  )
    return src.verdict === "needs_changes" ? "returned" : "passed";
  if (src.status === "done" && inProgress(dst)) return "live";
  if (dst.status === "planned" || dst.status === "ready") return "future";
  return "done";
}
