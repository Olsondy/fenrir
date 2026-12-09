import type { RunDetail } from "../../src/board/types.js";
import { edgeState, judgedSince, lastFailed } from "./layout.js";
export interface GraphState {
  tasks: Map<
    string,
    { status: string; verdict: string | null; failed: boolean }
  >;
  reworks: Set<number>;
}
export interface Effect {
  kind: string;
  key: string;
  start: number;
  dur: number;
}
export function stateKey(state: GraphState): string {
  return JSON.stringify([[...state.tasks].sort(), [...state.reworks].sort()]);
}
export function effectAttrs(
  base: string,
  items: Effect[],
  now: number,
  key: string,
  kinds: string[],
): { class: string; style?: string } {
  const item = items
    .filter((entry) => entry.key === key && kinds.includes(entry.kind))
    .at(-1);
  return item
    ? {
        class: `${base} fx-${item.kind}`,
        style: `--fx-delay:-${Math.round(now - item.start)}ms`,
      }
    : { class: base };
}
export function graphState(d: RunDetail): GraphState {
  return {
    tasks: new Map(
      d.tasks.map((t) => [
        t.id,
        { status: t.status, verdict: t.verdict, failed: lastFailed(t) },
      ]),
    ),
    reworks: new Set(d.reworks.map((r) => r.index)),
  };
}
export function diffEffects(
  prev: GraphState,
  d: RunDetail,
  now: number,
): { items: Effect[]; dots: { edge?: string; arc?: string; cls: string }[] } {
  const items: Effect[] = [],
    dots: { edge?: string; arc?: string; cls: string }[] = [],
    byId = new Map(d.tasks.map((t) => [t.id, t])),
    since = judgedSince(d);
  for (const t of d.tasks) {
    const was = prev.tasks.get(t.id);
    if (!was) items.push({ kind: "enter", key: t.id, start: now, dur: 400 });
    else if (was.status !== "done" && t.status === "done")
      items.push({ kind: "done", key: t.id, start: now, dur: 450 });
    else if (!was.failed && lastFailed(t))
      items.push({ kind: "fail", key: t.id, start: now, dur: 900 });
  }
  for (const t of d.tasks)
    for (const dep of t.after) {
      const src = byId.get(dep);
      if (!src) continue;
      const wasSrc = prev.tasks.get(dep),
        wasDst = prev.tasks.get(t.id),
        st = edgeState(src, t, since);
      if (
        (wasSrc && wasSrc.status !== "done" && src.status === "done") ||
        (!wasDst && src.status === "done")
      )
        dots.push({
          edge: `${dep}>${t.id}`,
          cls: st === "returned" ? "rework" : st === "passed" ? "pass" : "",
        });
      if (
        (st === "returned" || st === "passed") &&
        (!wasDst || !wasSrc || wasSrc.verdict !== src.verdict)
      )
        items.push({
          kind: "tag",
          key: `${dep}>${t.id}`,
          start: now,
          dur: 380,
        });
    }
  for (const r of d.reworks)
    if (!prev.reworks.has(r.index)) {
      items.push({ kind: "arc", key: String(r.index), start: now, dur: 700 });
      dots.push({ arc: String(r.index), cls: "rework" });
    }
  return { items, dots: dots.slice(0, 6) };
}
