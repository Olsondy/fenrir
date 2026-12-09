import { useLayoutEffect, useRef } from "preact/hooks";
import type {
  BoardTask,
  RunDetail,
  SpecDetail,
} from "../../src/board/types.js";
import {
  diffEffects,
  type Effect,
  effectAttrs,
  type GraphState,
  graphState,
  stateKey,
} from "../flow/effects.js";
import {
  arcGeometry,
  edgeGeometry,
  edgeState,
  GEO,
  judgedSince,
  layout,
  ticketLaneName,
} from "../flow/layout.js";
import { useT } from "../lib/i18n.js";

export function Graph({
  detail,
  tasks,
  selected,
  select,
  layoutTasks,
  liveTick = 0,
  replayArm,
}: {
  detail: RunDetail;
  tasks: BoardTask[];
  selected: string | null;
  select: (id: string) => void;
  layoutTasks?: BoardTask[];
  liveTick?: number;
  replayArm?: boolean | undefined;
}) {
  const t = useT(),
    all = layoutTasks ?? tasks,
    l = layout(all, detail),
    byId = new Map(tasks.map((task) => [task.id, task])),
    since = judgedSince(detail),
    overlay = useRef<SVGSVGElement>(null),
    frames = useRef(new Set<number>()),
    fx = useRef<{
      run: string | null;
      shown: GraphState | null;
      detail: RunDetail | null;
      tick: number;
      items: Effect[];
      dots: { edge?: string; arc?: string; cls: string }[];
      clear: boolean;
    }>({
      run: null,
      shown: null,
      detail: null,
      tick: liveTick,
      items: [],
      dots: [],
      clear: false,
    });
  const now = performance.now(),
    next = graphState(detail),
    current = fx.current;
  current.items = current.items.filter((item) => now - item.start < item.dur);
  if (current.detail !== detail || current.run !== detail.summary.id) {
    const same = current.run === detail.summary.id && current.shown !== null;
    const armed =
      replayArm === undefined ? liveTick !== current.tick : replayArm;
    const motion =
      document.documentElement.getAttribute("data-motion") === "live" &&
      !document.hidden &&
      !matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (same && armed && motion && current.shown) {
      const change = diffEffects(current.shown, detail, now);
      current.items = current.items.concat(change.items);
      current.dots = change.dots;
    } else if (
      !same ||
      (current.shown && stateKey(current.shown) !== stateKey(next))
    ) {
      current.items = [];
      current.dots = [];
      current.clear = true;
    }
    current.run = detail.summary.id;
    current.shown = next;
    current.detail = detail;
  }
  current.tick = liveTick;
  const paths = new Map<string, string>();
  for (const task of tasks)
    for (const id of task.after) {
      const a = l.pos.get(id),
        b = l.pos.get(task.id);
      if (a && b && byId.has(id))
        paths.set(`${id}>${task.id}`, edgeGeometry(a, b).d);
    }
  for (const r of detail.reworks) {
    const a = l.pos.get(r.from),
      b = l.pos.get(r.to);
    if (a && b) paths.set(`arc:${r.index}`, arcGeometry(a, b));
  }
  useLayoutEffect(() => {
    const svg = overlay.current;
    if (!svg) return;
    const clear = () => {
      for (const frame of frames.current) cancelAnimationFrame(frame);
      frames.current.clear();
      svg.replaceChildren();
    };
    if (current.clear) {
      clear();
      current.clear = false;
    }
    const dots = current.dots;
    current.dots = [];
    for (const dot of dots) {
      const pathData = paths.get(dot.edge ?? `arc:${dot.arc}`);
      if (!pathData) continue;
      const ns = "http://www.w3.org/2000/svg";
      const group = document.createElementNS(ns, "g"),
        path = document.createElementNS(ns, "path"),
        halo = document.createElementNS(ns, "circle"),
        circle = document.createElementNS(ns, "circle");
      group.setAttribute("class", `dot${dot.cls ? ` ${dot.cls}` : ""}`);
      path.setAttribute("d", pathData);
      path.setAttribute("fill", "none");
      path.setAttribute("stroke", "none");
      halo.setAttribute("r", "9");
      halo.setAttribute("class", "halo");
      circle.setAttribute("r", "4");
      group.append(path, halo, circle);
      svg.append(group);
      const start = performance.now();
      const animate = (time: number) => {
        const k = Math.min(1, (time - start) / 650),
          eased = k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2;
        const p = path.getPointAtLength(eased * path.getTotalLength());
        group.setAttribute("transform", `translate(${p.x},${p.y})`);
        if (k < 1) {
          const id = requestAnimationFrame((t) => {
            frames.current.delete(id);
            animate(t);
          });
          frames.current.add(id);
        } else group.remove();
      };
      const id = requestAnimationFrame((t) => {
        frames.current.delete(id);
        animate(t);
      });
      frames.current.add(id);
    }
  });
  useLayoutEffect(
    () => () => {
      for (const frame of frames.current) cancelAnimationFrame(frame);
      frames.current.clear();
    },
    [],
  );
  if (!all.length) return <div class="muted">{t("noTasks")}</div>;
  return (
    <div class="canvas">
      <div class="stage">
        <svg
          width={l.width}
          height={l.height}
          viewBox={`0 0 ${l.width} ${l.height}`}
          role="img"
          aria-label={t("graphAria")}
        >
          <defs>
            {[
              ["arrow", "var(--edge-done)"],
              ["arrow-live", "var(--accent)"],
              ["arrow-rw", "var(--rework)"],
              ["arrow-pass", "var(--pass)"],
              ["arrow-fut", "var(--edge)"],
            ].map(([id, fill]) => (
              <marker
                id={id}
                viewBox="0 0 10 10"
                refX="9"
                refY="5"
                markerWidth="7"
                markerHeight="7"
                orient="auto-start-reverse"
              >
                <path d="M0,1 L9,5 L0,9 z" fill={fill} />
              </marker>
            ))}
          </defs>
          {l.laneOwners.map((owner, i) => {
            const y = l.laneY.get(owner) ?? 0,
              label =
                "lane_labels" in detail
                  ? ticketLaneName(detail as SpecDetail, owner, t)
                  : owner === "host" || owner === "user"
                    ? t(`owner.${owner}`)
                    : owner;
            return (
              <g key={owner}>
                <rect
                  class="lane-box"
                  x={GEO.LEFT}
                  y={y}
                  width={l.width - GEO.LEFT * 2}
                  height={
                    GEO.PAD + (l.rows.get(owner) ?? 1) * (GEO.H + GEO.RY) - 4
                  }
                  rx="10"
                />
                <text class="lane-label" x={GEO.LEFT + 16} y={y + 21}>
                  <tspan class="n">{String(i + 1).padStart(2, "0")} / </tspan>
                  {label}
                </text>
              </g>
            );
          })}
          {tasks.flatMap((task) =>
            task.after.map((id) => {
              const a = l.pos.get(id),
                b = l.pos.get(task.id),
                source = byId.get(id);
              if (!a || !b || !source) return null;
              const state = edgeState(source, task, since),
                geo = edgeGeometry(a, b),
                marker: Record<string, string> = {
                  done: "arrow",
                  live: "arrow-live",
                  returned: "arrow-rw",
                  passed: "arrow-pass",
                  future: "arrow-fut",
                };
              const key = `${id}>${task.id}`;
              const attrs = effectAttrs(
                "tag " + (state === "returned" ? "c-rework" : "c-pass"),
                current.items,
                now,
                key,
                ["tag"],
              );
              const label = t(`edge.${state}`);
              return (
                <g key={key}>
                  <path
                    key={`${id}>${task.id}`}
                    class={`edge ${state}`}
                    d={geo.d}
                    marker-end={`url(#${marker[state]})`}
                  />
                  {(state === "returned" || state === "passed") && (
                    <g {...attrs}>
                      <rect
                        x={geo.tx}
                        y={geo.ty - 10}
                        width={label.length * 7 + 18}
                        height="20"
                        rx="10"
                      />
                      <text x={geo.tx + 9} y={geo.ty + 4}>
                        {label}
                      </text>
                    </g>
                  )}
                </g>
              );
            }),
          )}
          {detail.reworks.map((r) => {
            const a = l.pos.get(r.from),
              b = l.pos.get(r.to);
            return a && b ? (
              <path
                {...effectAttrs(
                  `arc${byId.get(r.to)?.status === "done" ? " settled" : ""}`,
                  current.items,
                  now,
                  String(r.index),
                  ["arc"],
                )}
                d={arcGeometry(a, b)}
                marker-end="url(#arrow-rw)"
              />
            ) : null;
          })}
          {tasks.map((task) => {
            const p = l.pos.get(task.id);
            return (
              p && (
                // biome-ignore lint/a11y/useSemanticElements: SVG graph nodes cannot contain HTML buttons.
                <g
                  key={task.id}
                  class={`node ${task.status} s-${task.status}${selected === task.id ? " sel" : ""}`}
                  transform={`translate(${p.x},${p.y})`}
                  role="button"
                  tabIndex={0}
                  onClick={() => select(task.id)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") select(task.id);
                  }}
                >
                  <g
                    {...effectAttrs("body", current.items, now, task.id, [
                      "enter",
                      "done",
                      "fail",
                    ])}
                  >
                    <rect class="box" width={GEO.W} height={GEO.H} rx="9" />
                    <text class="title" x="12" y="25">
                      {task.title.length > 25
                        ? `${task.title.slice(0, 24)}…`
                        : task.title}
                    </text>
                    <text class="sub" x="12" y="45">
                      {task.id} · {t(`task.${task.status}`)}
                    </text>
                  </g>
                </g>
              )
            );
          })}
        </svg>
        <svg
          ref={overlay}
          class="dots"
          width={l.width}
          height={l.height}
          viewBox={`0 0 ${l.width} ${l.height}`}
          aria-hidden="true"
        />
      </div>
    </div>
  );
}
