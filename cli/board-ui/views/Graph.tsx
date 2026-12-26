import { useId, useLayoutEffect, useRef, useState } from "preact/hooks";
import type {
  BoardTask,
  RunDetail,
  SpecDetail,
} from "../../src/board/types.js";
import { Icon, RoughLines, Who } from "../components/common.js";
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
  arcRing,
  edgeGeometry,
  edgeState,
  type FlowRing,
  flowRings,
  GEO,
  inProgress,
  judgedSince,
  layout,
  ticketLaneName,
} from "../flow/layout.js";
import { computeGraphScale, findLiveScrollTarget } from "../flow/viewport.js";
import { fit as fitTitle, tidyPaths } from "../lib/format.js";
import { type Translate, useT } from "../lib/i18n.js";
import { liveLanes } from "../lib/talk.js";

/** A ring that travels along a line in a loop, so that the current step shows where lines overlap. */
function Ring({ ring, cls }: { ring: FlowRing; cls: string }) {
  return (
    <circle
      class={`flow-dot ${cls}`}
      r="6"
      style={{
        offsetPath: `path("${ring.d}")`,
        animationDuration: `${ring.duration}s`,
        "--from": `${ring.from}px`,
        "--to": `${ring.length}px`,
      }}
    />
  );
}

/** The node's accessible name: title, status, verdict and a failed last attempt, as the old page said. */
function nodeName(task: BoardTask, failed: boolean, t: Translate): string {
  return [
    task.title,
    t(`task.${task.status}`),
    task.verdict ? t(`verdict.${task.verdict}`) : null,
    failed ? t("lastAttemptFailed") : null,
  ]
    .filter(Boolean)
    .join(", ");
}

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
    roughId = `rough-lines-${useId()}`,
    rough = `url(#${roughId})`,
    canvas = useRef<HTMLDivElement>(null),
    scrolled = useRef<string | null>(null),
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
  const [containerWidth, setContainerWidth] = useState(0);
  const scale =
    typeof ResizeObserver === "undefined"
      ? 1
      : computeGraphScale(l.width, containerWidth);
  const width = Math.round(l.width * scale),
    height = Math.round(l.height * scale),
    graphId = `${"lane_labels" in detail ? "spec" : "run"}:${detail.summary.id}`;
  useLayoutEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const measure = () => setContainerWidth(element.clientWidth);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [all.length > 0]);
  useLayoutEffect(() => {
    const element = canvas.current;
    if (!element || containerWidth <= 0 || scrolled.current === graphId) return;
    element.scrollLeft =
      findLiveScrollTarget(tasks, l.pos, scale, containerWidth, l.width) ?? 0;
    scrolled.current = graphId;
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
  // These lines have a ring in a loop, so they need none for the moment of the handover.
  const looping = new Set<string>();
  for (const task of tasks)
    for (const id of task.after) {
      const a = l.pos.get(id),
        b = l.pos.get(task.id);
      if (a && b && byId.has(id))
        paths.set(`${id}>${task.id}`, edgeGeometry(a, b).d);
      if (inProgress(task) && byId.get(id)?.status === "done")
        looping.add(`${id}>${task.id}`);
    }
  for (const r of detail.reworks) {
    const a = l.pos.get(r.from),
      b = l.pos.get(r.to);
    if (a && b) paths.set(`arc:${r.index}`, arcGeometry(a, b));
    const to = byId.get(r.to);
    if (to && inProgress(to)) looping.add(`arc:${r.index}`);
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
      const key = dot.edge ?? `arc:${dot.arc}`,
        pathData = paths.get(key);
      if (!pathData || looping.has(key)) continue;
      const ns = "http://www.w3.org/2000/svg";
      const group = document.createElementNS(ns, "g"),
        path = document.createElementNS(ns, "path"),
        circle = document.createElementNS(ns, "circle");
      group.setAttribute("class", `dot${dot.cls ? ` ${dot.cls}` : ""}`);
      path.setAttribute("d", pathData);
      path.setAttribute("fill", "none");
      path.setAttribute("stroke", "none");
      circle.setAttribute("r", "6");
      group.append(path, circle);
      svg.append(group);
      const start = performance.now();
      const animate = (time: number) => {
        const k = Math.min(1, (time - start) / 1800),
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
    <div class="canvas" ref={canvas}>
      <div class="stage" style={{ width: `${width}px`, height: `${height}px` }}>
        <svg
          width={width}
          height={height}
          viewBox={`0 0 ${l.width} ${l.height}`}
          role="img"
          aria-label={t("graphAria")}
        >
          <defs>
            <RoughLines id={roughId} width={l.width} height={l.height} />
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
          {l.laneOwners.map((owner) => {
            const y = l.laneY.get(owner) ?? 0;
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
                `tag ${state === "returned" ? "c-rework" : "c-pass"}`,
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
                    filter={rough}
                    marker-end={`url(#${marker[state]})`}
                  />
                  {(state === "returned" || state === "passed") && (
                    <g {...attrs}>
                      <rect
                        x={geo.tx}
                        y={geo.ty - 10}
                        width={
                          [...label].reduce(
                            (sum, char) =>
                              sum + (char.charCodeAt(0) > 255 ? 11.5 : 6.6),
                            0,
                          ) + 18
                        }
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
                filter={rough}
                marker-end="url(#arrow-rw)"
              />
            ) : null;
          })}
          {/* After every line, so that no line covers a ring; before the nodes, which hide its ends. */}
          {tasks.filter(inProgress).flatMap((task) => {
            const to = l.pos.get(task.id),
              sources = task.after.flatMap((id) => {
                const source = byId.get(id),
                  at = l.pos.get(id);
                return at && source?.status === "done" ? [{ source, at }] : [];
              });
            if (!to) return [];
            return flowRings(
              sources.map((s) => s.at),
              to,
            ).map((ring, i) => {
              const source = sources[i]?.source;
              return (
                source && (
                  <Ring
                    key={`${source.id}>${task.id}`}
                    ring={ring}
                    cls={edgeState(source, task, since)}
                  />
                )
              );
            });
          })}
          {detail.reworks.flatMap((r) => {
            const a = l.pos.get(r.from),
              b = l.pos.get(r.to),
              to = byId.get(r.to);
            return a && b && to && inProgress(to)
              ? arcRing(a, b).map((ring) => (
                  <Ring key={`arc:${r.index}`} ring={ring} cls="returned" />
                ))
              : [];
          })}
          {tasks.map((task) => {
            const p = l.pos.get(task.id),
              failed =
                task.attempts.at(-1)?.status === "failed" &&
                task.status === "checking";
            const doing = liveLanes(detail.lanes)
              .find((lane) => lane.key === task.current_lane)
              ?.activities.at(-1);
            const verdict = task.status === "done" ? task.verdict : null;
            const iconStatus =
              verdict === "passed"
                ? "done"
                : verdict === "needs_changes"
                  ? "rework"
                  : task.status;
            return (
              p && (
                // biome-ignore lint/a11y/useSemanticElements: SVG graph nodes cannot contain HTML buttons.
                <g
                  key={task.id}
                  class={`node ${task.status} s-${task.status}${failed ? " lastfail" : ""}${selected === task.id ? " sel" : ""}`}
                  transform={`translate(${p.x},${p.y})`}
                  role="button"
                  // SVG attributes are case-sensitive: only lowercase tabindex makes the node focusable.
                  {...{ tabindex: 0 }}
                  aria-label={nodeName(task, failed, t)}
                  onClick={() => select(task.id)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      select(task.id);
                    }
                  }}
                >
                  <title>
                    {nodeName(task, failed, t) +
                      (task.note
                        ? `
${task.note}`
                        : "")}
                  </title>
                  <g
                    {...effectAttrs("body", current.items, now, task.id, [
                      "enter",
                      "done",
                      "fail",
                    ])}
                  >
                    <rect
                      class="ring"
                      x="-5"
                      y="-5"
                      width={GEO.W + 10}
                      height={GEO.H + 10}
                      rx="12"
                    />
                    <rect class="box" width={GEO.W} height={GEO.H} rx="9" />
                    <text class="title" x="12" y="25">
                      {fitTitle(task.title, 22)}
                    </text>
                    {doing ? (
                      <g class="doing-now">
                        <title>{doing.summary}</title>
                        <g transform="translate(11,34)">
                          <Icon name={doing.kind} size={14} />
                        </g>
                        <text x="29" y="45">
                          {fitTitle(
                            tidyPaths(doing.summary),
                            // Leaves room for the attempts badge.
                            task.attempts.length > 1 ? 22 : 27,
                          )}
                        </text>
                      </g>
                    ) : (
                      <text class="sub" x="12" y="45">
                        {task.id}
                        {task.ticket?.cycle && task.ticket.cycle > 1
                          ? ` · ${t("node.cycle", { n: task.ticket.cycle })}`
                          : ""}
                      </text>
                    )}
                    {task.ticket?.children && (
                      <>
                        <rect
                          class="bar-bg"
                          x={GEO.W - 102}
                          y={GEO.H - 21}
                          width="60"
                          height="4"
                          rx="2"
                        />
                        <rect
                          class="bar"
                          x={GEO.W - 102}
                          y={GEO.H - 21}
                          width={
                            (60 * task.ticket.children.done) /
                            Math.max(1, task.ticket.children.total)
                          }
                          height="4"
                          rx="2"
                        />
                        <text class="sub" x={GEO.W - 36} y={GEO.H - 16}>
                          {task.ticket.children.done}/
                          {task.ticket.children.total}
                        </text>
                      </>
                    )}
                    <g
                      class="icw"
                      transform={`translate(${GEO.W - 26},10)`}
                      style={{
                        color:
                          verdict === "passed"
                            ? "var(--pass)"
                            : verdict
                              ? "var(--rework)"
                              : "var(--c)",
                      }}
                    >
                      <Icon name={iconStatus} size={16} />
                    </g>
                    {task.attempts.length > 1 && (
                      <g
                        class="badge"
                        transform={`translate(${GEO.W - 36},${GEO.H - 22})`}
                      >
                        <title>
                          {t("attemptsCount", { n: task.attempts.length })}
                        </title>
                        <rect width="26" height="15" rx="7.5" />
                        <text x="13" y="11" text-anchor="middle">
                          ×{task.attempts.length}
                        </text>
                      </g>
                    )}
                  </g>
                </g>
              )
            );
          })}
        </svg>
        <svg
          ref={overlay}
          class="dots"
          width={width}
          height={height}
          viewBox={`0 0 ${l.width} ${l.height}`}
          aria-hidden="true"
        />
        <div class="lane-label-layer" aria-hidden="true">
          {l.laneOwners.map((owner, i) => {
            const y = l.laneY.get(owner) ?? 0,
              label =
                "lane_labels" in detail ? (
                  ticketLaneName(detail as SpecDetail, owner, t)
                ) : (
                  <Who name={owner} />
                ),
              kind = detail.lanes.find((lane) => lane.role === owner)?.kind;
            return (
              <div
                class="lane-label-row"
                // Preact 11 adds no unit to numeric styles: give px explicitly.
                style={{ top: `${(y + 5) * scale}px` }}
                key={owner}
              >
                <div
                  class="lane-label"
                  style={{
                    marginLeft: `${(GEO.LEFT + 16) * scale}px`,
                    fontSize: `${12 * scale}px`,
                  }}
                >
                  <span class="n">{String(i + 1).padStart(2, "0")} / </span>
                  {label}
                  {kind && (
                    <span class="kind" style={{ fontSize: `${11 * scale}px` }}>
                      {kind}
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
