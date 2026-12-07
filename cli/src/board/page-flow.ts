// The workflow panel of the board page: the task graph, its transitions and the
// replay player. Inlined into the page by page.ts; the same rules apply (DOM
// APIs and textContent only, see cli/test/board-page.test.ts).

export const FLOW_STYLE = String.raw`
.flow-head { display: flex; align-items: flex-start; gap: 10px; padding: 14px 18px 0; }
.flow-head .label { padding-top: 8px; }
.canvas { overflow: auto; padding: 8px 0 0; }
.canvas svg { display: block; }
.stage { position: relative; }
.stage .dots { position: absolute; left: 0; top: 0; pointer-events: none; overflow: visible; }
.lane-box { fill: var(--lane-fill); stroke: var(--lane-line); stroke-dasharray: 5 5; }
.lane-label { font: 600 12px var(--sans); fill: var(--text-2); }
.lane-label .n, .lane-label .kind { fill: var(--text-3); }
.lane-label .kind { font: 500 11px var(--mono); }
.edge { fill: none; stroke: var(--edge); stroke-width: 1.5; }
.edge.done { stroke: var(--edge-done); }
.edge.future { stroke-dasharray: 4 5; opacity: .7; }
.edge.live { stroke: var(--accent); stroke-width: 2; stroke-dasharray: 7 7; }
.edge.returned { stroke: var(--rework); stroke-width: 2; }
.edge.passed { stroke: var(--pass); stroke-width: 2; }
html[data-motion="live"] .edge.live { animation: flow .9s linear infinite; }
@keyframes flow { to { stroke-dashoffset: -14; } }
.arc { fill: none; stroke: var(--rework); stroke-width: 2; stroke-dasharray: 6 5; }
.arc.settled { opacity: .45; }
.tag rect { fill: var(--panel); stroke: var(--c); stroke-opacity: .5; }
.tag text { font: 600 11px var(--sans); fill: var(--c); }
.c-rework { --c: var(--rework); }
.c-pass { --c: var(--pass); }
.node { cursor: pointer; }
.node .box { fill: var(--f); stroke: var(--c); stroke-width: 1.2; }
.node.planned .box, .node.ready .box, .node.dropped .box { fill: var(--panel); }
.node.planned .box { stroke-dasharray: 5 4; }
.node.lastfail .box { stroke: var(--fail); stroke-width: 1.8; }
.node .title { font: 600 13px var(--sans); fill: var(--text); }
.node .sub { font: 11px var(--mono); fill: var(--text-2); }
.node.done .title, .node.dropped .title { fill: var(--text-2); }
.node.sel .box { stroke-width: 2.6; }
.node .ring { fill: none; stroke: var(--c); stroke-width: 2; opacity: 0; }
.node .badge rect { fill: var(--c); }
.node.lastfail .badge rect { fill: var(--fail); }
.node .badge text { font: 700 10px var(--mono); fill: var(--panel); }
html[data-motion="live"] .node.waiting-user .ring, html[data-motion="live"] .node.running .ring, html[data-motion="live"] .node.checking .ring { animation: breathe 2.2s ease-in-out infinite; }
@keyframes breathe { 0%, 100% { opacity: 0; } 50% { opacity: .55; } }
.node:focus-visible .box { stroke-width: 3; }
.body, .icw, .tag { transform-box: fill-box; transform-origin: center; }
html[data-motion="live"] .body.fx-enter { animation: fx-enter .4s cubic-bezier(.2, .9, .3, 1.2) var(--fx-delay, 0s) both; }
html[data-motion="live"] .body.fx-done .icw { animation: fx-pop .45s cubic-bezier(.2, .9, .3, 1.6) var(--fx-delay, 0s) both; }
html[data-motion="live"] .body.fx-fail .box { animation: fx-flash .9s ease-out var(--fx-delay, 0s); }
html[data-motion="live"] .tag.fx-tag { animation: fx-pop .38s cubic-bezier(.2, .9, .3, 1.4) var(--fx-delay, 0s) both; }
html[data-motion="live"] .arc.fx-arc { animation: fx-draw .7s ease-out var(--fx-delay, 0s); }
@keyframes fx-enter { from { opacity: 0; transform: translateY(6px) scale(.94); } }
@keyframes fx-pop { from { opacity: 0; transform: scale(.3); } }
@keyframes fx-flash { 0%, 40% { fill: var(--fail-fill); stroke: var(--fail); stroke-width: 2.6; } }
@keyframes fx-draw { from { stroke-dashoffset: 120; } to { stroke-dashoffset: 0; } }
.dot circle { fill: var(--accent); }
.dot.rework circle { fill: var(--rework); }
.dot.pass circle { fill: var(--pass); }
.dot .halo { opacity: .25; }
.card { margin-left: auto; width: min(380px, 50%); padding: 10px 14px; background: var(--panel); border: 1px solid var(--line); border-radius: 8px; }
.card h3 { margin: 0 0 8px; font-size: 12px; color: var(--text-2); font-weight: 500; }
.card ol { margin: 0; padding: 0; list-style: none; display: grid; gap: 6px; }
.card li { display: grid; grid-template-columns: auto 1fr; gap: 8px; font-size: 12.5px; }
.card .id { font: 700 12px var(--mono); color: var(--run); white-space: nowrap; }
.card .txt { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.caption { margin: 10px 18px 16px; padding: 11px 16px; border-radius: 8px; border: 1px solid var(--line); text-align: center; font-size: 14px; min-height: 46px; display: flex; align-items: center; justify-content: center; gap: 10px; }
.caption .step { font: 700 12px var(--sans); color: var(--accent); padding: 2px 8px; border-radius: 999px; background: var(--accent-soft); white-space: nowrap; }
.caption .what { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.caption .note { font: 11.5px var(--mono); color: var(--text-2); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 40%; }
html[data-motion="live"] .caption .what { animation: rise .35s ease-out; }
@keyframes rise { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: none; } }
.replay { display: flex; align-items: center; gap: 8px; margin: 0 18px 14px; font: 11.5px var(--mono); color: var(--text-2); flex-wrap: wrap; }
.replay input { flex: 1; min-width: 160px; accent-color: var(--accent); }
.replay .tool.icon { padding: 6px 8px; }
.speed { display: inline-flex; border: 1px solid var(--line); border-radius: 8px; overflow: hidden; }
.speed button { border: 0; background: none; padding: 5px 9px; font: 12px var(--mono); cursor: pointer; color: var(--text-2); }
.speed button[aria-pressed="true"] { background: var(--text); color: var(--panel); }
`;

export const FLOW_SCRIPT = String.raw`
// ---------- workflow graph ----------
const GEO = { W: 212, H: 60, CX: 64, RY: 14, PAD: 34, LEFT: 24, TOP: 8 };
/** Effect durations in ms; a re-render continues an effect by its age. */
const FX = { enter: 400, done: 450, fail: 900, tag: 380, arc: 700, dot: 650 };
const MAX_DOTS = 6;
const SPEEDS = [1, 2, 4];
/** Graph state last shown, running effects, the dot overlay kept across renders, the canvas scroll. */
const fx = { run: null, shown: null, items: [], overlay: null, scroll: null, follow: null };

/** Forgets the state shown and its effects, so switching runs never animates. */
function resetEffects() {
  fx.run = null; fx.shown = null; fx.items = []; fx.follow = null;
  if (fx.overlay) put(fx.overlay);
}
function motionOn() {
  return document.documentElement.getAttribute("data-motion") === "live" && !document.hidden && !matchMedia("(prefers-reduced-motion: reduce)").matches;
}
function ownerName(o) { return o === "user" || o === "host" ? OWNER_LABEL[o] : o; }
function byOrder(tasks) { return tasks.slice().sort((a, b) => a.order - b.order); }
function owners(tasks) {
  const seen = [];
  for (const o of ["user", "host"]) if (tasks.some((t) => t.owner === o)) seen.push(o);
  for (const t of byOrder(tasks)) if (!seen.includes(t.owner)) seen.push(t.owner);
  return seen;
}
function depthOf(tasks) {
  const byId = new Map(tasks.map((t) => [t.id, t])), depth = new Map();
  const visit = (t, path) => {
    if (depth.has(t.id)) return depth.get(t.id);
    if (path.has(t.id)) return 0;
    path.add(t.id);
    const d = t.after.reduce((m, id) => byId.has(id) ? Math.max(m, visit(byId.get(id), path) + 1) : m, 0);
    depth.set(t.id, d);
    return d;
  };
  for (const t of tasks) visit(t, new Set());
  return depth;
}
/** Positions by lane (owner) and column (dependency depth); stable because cells are ordered by registration. */
function layout(tasks, d) {
  const { W, H, CX, RY, PAD, LEFT, TOP } = GEO;
  // Tickets carry their lane key in owner; their lanes follow the spec's split (see ticketLanes).
  const depth = depthOf(tasks), laneOwners = d && d.lane_labels ? ticketLanes(d, tasks) : owners(tasks), cell = new Map();
  for (const t of byOrder(tasks)) {
    const key = t.owner + "|" + depth.get(t.id);
    cell.set(key, (cell.get(key) || []).concat(t));
  }
  const rows = new Map(laneOwners.map((o) => [o, Math.max(1, ...[...cell.entries()].filter(([k]) => k.startsWith(o + "|")).map(([, v]) => v.length))]));
  const cols = Math.max(...tasks.map((t) => depth.get(t.id))) + 1;
  const pos = new Map(), laneY = new Map();
  let y = TOP;
  for (const o of laneOwners) {
    laneY.set(o, y);
    for (const [k, list] of cell) {
      if (!k.startsWith(o + "|")) continue;
      const col = Number(k.split("|")[1]);
      list.forEach((t, i) => pos.set(t.id, { x: LEFT + 16 + col * (W + CX), y: y + PAD + i * (H + RY) }));
    }
    y += PAD + rows.get(o) * (H + RY) + 10;
  }
  return { pos, laneOwners, laneY, rows, width: LEFT * 2 + 32 + cols * (W + CX) - CX, height: y + 8 };
}
function roundPath(pts, r) {
  let d = "M" + pts[0][0] + "," + pts[0][1];
  for (let i = 1; i < pts.length - 1; i++) {
    const [px, py] = pts[i - 1], [cx, cy] = pts[i], [nx, ny] = pts[i + 1];
    const l1 = Math.hypot(cx - px, cy - py), l2 = Math.hypot(nx - cx, ny - cy), rad = Math.min(r, l1 / 2, l2 / 2);
    if (!rad) { d += " L" + cx + "," + cy; continue; }
    d += " L" + (cx - (cx - px) / l1 * rad) + "," + (cy - (cy - py) / l1 * rad) + " Q" + cx + "," + cy + " " + (cx + (nx - cx) / l2 * rad) + "," + (cy + (ny - cy) / l2 * rad);
  }
  const last = pts[pts.length - 1];
  return d + " L" + last[0] + "," + last[1];
}
function edgeGeometry(a, b) {
  const { W, H, CX } = GEO;
  const x1 = a.x + W, y1 = a.y + H / 2, x2 = b.x - 2, y2 = b.y + H / 2, mx = x1 + CX / 2;
  return { d: y1 === y2 ? "M" + x1 + "," + y1 + " H" + x2 : roundPath([[x1, y1], [mx, y1], [mx, y2], [x2, y2]], 10), tx: mx + 6, ty: y1 === y2 ? y1 - 14 : (y1 + y2) / 2 };
}
/** Leaves the judge by its left side, drops down the column gap and enters the reworked task from below, so it never crosses a node stacked under the judge. */
function arcGeometry(a, b) {
  const { W, H, CX } = GEO;
  const gap = a.x - CX / 2 + 8, below = Math.max(a.y, b.y) + H + 12;
  return roundPath([[a.x, a.y + H / 2], [gap, a.y + H / 2], [gap, below], [b.x + W / 2, below], [b.x + W / 2, b.y + H + 2]], 10);
}
function lastFailed(t) {
  const a = t.attempts[t.attempts.length - 1];
  return Boolean(a) && a.status === "failed" && t.status === "checking";
}
/**
 * When each task's latest agent attempt was dispatched. A verdict applies to tasks registered after the judging
 * task started, whether the host registers them before or after recording the verdict; a task registered
 * earlier (a CI task from sign-off) keeps an ordinary edge.
 */
function judgedSince(d) {
  const since = new Map();
  for (const l of d.lanes) if (l.task && (!since.has(l.task) || since.get(l.task) < l.dispatched_at)) since.set(l.task, l.dispatched_at);
  return since;
}
/** returned / passed (a verdict towards a task registered after its judge started), live, future or done. */
function edgeState(src, dst, since) {
  const from = since.get(src.id) || src.verdict_at;
  if (!src.ticket && src.status === "done" && src.verdict && from && dst.created_at >= from) return src.verdict === "needs_changes" ? "returned" : "passed";
  if (src.status === "done" && ["running", "waiting-user", "checking", "rework"].includes(dst.status)) return "live";
  if (dst.status === "planned" || dst.status === "ready") return "future";
  return "done";
}
function textWidth(text) { let w = 0; for (const ch of text) w += ch.charCodeAt(0) > 255 ? 11.5 : 6.6; return Math.ceil(w); }

// ---------- transitions ----------
function graphState(d) {
  return {
    tasks: new Map(d.tasks.map((t) => [t.id, { status: t.status, verdict: t.verdict, failed: lastFailed(t) }])),
    reworks: new Set(d.reworks.map((r) => r.index)),
  };
}
function stateKey(st) { return JSON.stringify([[...st.tasks].sort(), [...st.reworks].sort()]); }
/** Effects for what changed between the state last shown and d. */
function diffEffects(prev, d, now) {
  const out = [], dots = [], byId = new Map(d.tasks.map((t) => [t.id, t])), since = judgedSince(d);
  for (const t of d.tasks) {
    const was = prev.tasks.get(t.id);
    if (!was) out.push({ kind: "enter", key: t.id, start: now, dur: FX.enter });
    else if (was.status !== "done" && t.status === "done") out.push({ kind: "done", key: t.id, start: now, dur: FX.done });
    else if (!was.failed && lastFailed(t)) out.push({ kind: "fail", key: t.id, start: now, dur: FX.fail });
  }
  for (const t of d.tasks) for (const dep of t.after) {
    const src = byId.get(dep);
    if (!src) continue;
    const wasSrc = prev.tasks.get(dep), wasDst = prev.tasks.get(t.id), st = edgeState(src, t, since);
    const finished = wasSrc && wasSrc.status !== "done" && src.status === "done";
    const appeared = !wasDst && src.status === "done";
    if (finished || appeared) dots.push({ edge: dep + ">" + t.id, cls: st === "returned" ? "rework" : st === "passed" ? "pass" : "" });
    if ((st === "returned" || st === "passed") && (!wasDst || !wasSrc || wasSrc.verdict !== src.verdict)) out.push({ kind: "tag", key: dep + ">" + t.id, start: now, dur: FX.tag });
  }
  for (const r of d.reworks) if (!prev.reworks.has(r.index)) {
    out.push({ kind: "arc", key: String(r.index), start: now, dur: FX.arc });
    dots.push({ arc: String(r.index), cls: "rework" });
  }
  return { items: out, dots: dots.slice(0, MAX_DOTS) };
}
/** Updates the effect list for this render; returns the dots to start. */
function updateEffects(d, arm) {
  const now = performance.now(), next = graphState(d);
  const same = fx.run === d.summary.id && fx.shown !== null;
  fx.items = fx.items.filter((i) => now - i.start < i.dur);
  let dots = [];
  if (same && arm && motionOn()) {
    const found = diffEffects(fx.shown, d, now);
    fx.items = fx.items.concat(found.items);
    dots = found.dots;
  } else if (!same || stateKey(fx.shown) !== stateKey(next)) {
    // A jump (run switch, scrubber, step back): nothing carries over.
    fx.items = [];
    if (fx.overlay) put(fx.overlay);
  }
  fx.run = d.summary.id;
  fx.shown = next;
  return dots;
}
/**
 * Class and age for an element with a running effect: a rebuilt element continues where the old one was.
 * The age goes into --fx-delay, which inherits, because an effect may animate a child of the element.
 */
function fxAttrs(base, kinds, key) {
  const now = performance.now();
  const item = fx.items.filter((i) => i.key === key && kinds.includes(i.kind)).at(-1);
  return item ? { class: base + " fx-" + item.kind, style: "--fx-delay:-" + Math.round(now - item.start) + "ms" } : { class: base };
}
function travel(pathData, cls) {
  const path = s("path", { d: pathData, fill: "none", stroke: "none" });
  const g = s("g", { class: "dot" + (cls ? " " + cls : "") }, path, s("circle", { r: 9, class: "halo" }), s("circle", { r: 4 }));
  fx.overlay.append(g);
  const start = performance.now();
  const frame = (now) => {
    if (!g.isConnected) { g.remove(); return; }
    const k = Math.min(1, (now - start) / FX.dot), e = k < .5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
    const p = path.getPointAtLength(e * path.getTotalLength());
    g.setAttribute("transform", "translate(" + p.x + "," + p.y + ")");
    if (k < 1) requestAnimationFrame(frame); else g.remove();
  };
  requestAnimationFrame(frame);
}

// ---------- graph ----------
function renderFlow(d, arm) {
  return flowPanel(d, d.tasks.length || ui.replay ? renderGraph(d, arm) : h("div", { class: "muted" }, tr("noTasks")));
}
function renderGraph(d, arm) {
  const { W, H, LEFT, PAD, RY } = GEO;
  // A replay keeps the layout of the whole run, so nothing moves while it plays.
  const all = ui.replay && ui.detail && ui.detail.tasks.length ? ui.detail.tasks : d.tasks;
  if (!all.length) return h("div", { class: "muted" }, tr("noTasks"));
  const L = layout(all, d), byId = new Map(d.tasks.map((t) => [t.id, t])), since = judgedSince(d);
  const dots = updateEffects(d, arm);
  const svg = s("svg", { width: L.width, height: L.height, viewBox: "0 0 " + L.width + " " + L.height, role: "img", "aria-label": tr("graphAria") },
    s("defs", {}, [["arrow", "var(--edge-done)"], ["arrow-live", "var(--accent)"], ["arrow-rw", "var(--rework)"], ["arrow-pass", "var(--pass)"], ["arrow-fut", "var(--edge)"]].map(([id, fill]) =>
      s("marker", { id, viewBox: "0 0 10 10", refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: "auto-start-reverse" }, s("path", { d: "M0,1 L9,5 L0,9 z", fill })))));
  const kindOf = new Map((d.lane_labels ? [] : (ui.detail || d).lanes).map((l) => [l.role, l.kind]));
  const labels = s("g", {});
  L.laneOwners.forEach((o, i) => {
    const ly = L.laneY.get(o);
    svg.append(s("rect", { class: "lane-box", x: LEFT, y: ly, width: L.width - LEFT * 2, height: PAD + L.rows.get(o) * (H + RY) - 4, rx: 10 }));
    labels.append(s("text", { class: "lane-label", x: LEFT + 16, y: ly + 21 }, s("tspan", { class: "n" }, String(i + 1).padStart(2, "0") + " / "), d.lane_labels ? fit(ticketLaneName(d, o), Math.max(24, Math.floor((L.width - LEFT * 2 - 60) / 7))) : ownerName(o),
      kindOf.has(o) ? s("tspan", { class: "kind", dx: 8 }, kindOf.get(o)) : null));
  });
  const paths = new Map(), tags = s("g", {});
  for (const t of d.tasks) for (const dep of t.after) {
    const a = L.pos.get(dep), b = L.pos.get(t.id), src = byId.get(dep);
    if (!a || !b || !src) continue;
    const st = edgeState(src, t, since), geo = edgeGeometry(a, b), key = dep + ">" + t.id;
    paths.set(key, geo.d);
    svg.append(s("path", { class: "edge " + st, d: geo.d, "marker-end": "url(#" + { done: "arrow", live: "arrow-live", returned: "arrow-rw", passed: "arrow-pass", future: "arrow-fut" }[st] + ")" }));
    if (st === "returned" || st === "passed") {
      const label = EDGE_LABEL[st], attrs = fxAttrs("tag " + (st === "returned" ? "c-rework" : "c-pass"), ["tag"], key);
      tags.append(s("g", attrs, s("rect", { x: geo.tx, y: geo.ty - 10, width: textWidth(label) + 18, height: 20, rx: 10 }), s("text", { x: geo.tx + 9, y: geo.ty + 4 }, label)));
    }
  }
  for (const r of d.reworks) {
    const a = L.pos.get(r.from), b = L.pos.get(r.to), target = byId.get(r.to);
    if (!a || !b) continue;
    const pathData = arcGeometry(a, b), attrs = fxAttrs("arc" + (target && target.status === "done" ? " settled" : ""), ["arc"], String(r.index));
    paths.set("arc:" + r.index, pathData);
    svg.append(s("path", { ...attrs, d: pathData, "marker-end": "url(#arrow-rw)" }, s("title", {}, tr("step.reworkBy", { by: r.from, task: r.to }) + (r.note ? " · " + r.note : ""))));
  }
  for (const t of d.tasks) {
    const p = L.pos.get(t.id);
    if (p) svg.append(renderNode(t, p));
  }
  svg.append(tags, labels);
  if (!fx.overlay) fx.overlay = s("svg", { class: "dots", "aria-hidden": "true" });
  for (const [k, v] of Object.entries({ width: L.width, height: L.height, viewBox: "0 0 " + L.width + " " + L.height })) fx.overlay.setAttribute(k, String(v));
  const canvas = h("div", { class: "canvas" }, h("div", { class: "stage" }, svg, fx.overlay));
  canvas.addEventListener("scroll", () => {
    labels.setAttribute("transform", "translate(" + canvas.scrollLeft + ",0)");
    fx.scroll = { run: d.summary.id, left: canvas.scrollLeft };
  });
  const step = ui.replay && arm ? flowSteps()[ui.replay.step - 1] : null;
  if (step && step.task) fx.follow = { run: d.summary.id, task: step.task };
  requestAnimationFrame(() => {
    // A newer render may have replaced this canvas already; the overlay moves with the newest one.
    if (fx.overlay.isConnected) for (const dot of dots) { const pd = paths.get(dot.edge || "arc:" + dot.arc); if (pd) travel(pd, dot.cls); }
    placeCanvas(canvas, labels, d, L);
  });
  return canvas;
}
function renderNode(t, p) {
  const { W, H } = GEO, failed = lastFailed(t);
  // A verdict replaces the done icon only while the task is done; later statuses show their own.
  const verdict = t.status === "done" ? t.verdict : null;
  const ic = icon(verdict === "passed" ? "done" : verdict === "needs_changes" ? "rework" : t.status);
  for (const [k, v] of Object.entries({ x: W - 26, y: 10, width: 16, height: 16, style: "color: " + (verdict === "passed" ? "var(--pass)" : verdict ? "var(--rework)" : "var(--c)") })) ic.setAttribute(k, String(v));
  const name = t.title + ", " + TASK_LABEL[t.status] + (t.verdict ? ", " + VERDICT_LABEL[t.verdict] : "") + (failed ? ", " + tr("lastAttemptFailed") : "");
  const n = t.attempts.length;
  return s("g", { class: "node s-" + t.status + " " + t.status + (failed ? " lastfail" : "") + (t.id === ui.task ? " sel" : ""), transform: "translate(" + p.x + "," + p.y + ")",
    tabindex: 0, role: "button", "aria-label": name,
    onclick: () => { ui.task = t.id; render(); }, onkeydown: (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); ui.task = t.id; render(); } } },
    s("title", {}, name + (t.note ? "\n" + t.note : "")),
    s("g", fxAttrs("body", ["enter", "done", "fail"], t.id),
      s("rect", { class: "ring", x: -5, y: -5, width: W + 10, height: H + 10, rx: 12 }),
      s("rect", { class: "box", width: W, height: H, rx: 8 }),
      s("text", { class: "title", x: 14, y: 25 }, fit(t.title, 22)),
      s("text", { class: "sub", x: 14, y: 44 }, short(t.id, 16) + (t.ticket && t.ticket.cycle > 1 ? " · " + tr("node.cycle", { n: t.ticket.cycle }) : "")),
      // A ticket with its own sub-issues shows how far they are.
      t.ticket && t.ticket.children ? [s("rect", { class: "bar-bg", x: W - 102, y: H - 21, width: 60, height: 4, rx: 2 }),
        s("rect", { class: "bar", x: W - 102, y: H - 21, width: Math.round(60 * t.ticket.children.done / Math.max(1, t.ticket.children.total)), height: 4, rx: 2 }),
        s("text", { class: "sub", x: W - 36, y: H - 16 }, t.ticket.children.done + "/" + t.ticket.children.total)] : null,
      s("g", { class: "icw" }, ic),
      n > 1 ? s("g", { class: "badge", transform: "translate(" + (W - 36) + "," + (H - 22) + ")" }, s("title", {}, tr("attemptsCount", { n })),
        s("rect", { width: 26, height: 15, rx: 7.5 }), s("text", { x: 13, y: 11, "text-anchor": "middle" }, "×" + n)) : null));
}
/** Keeps the user's scroll across renders; during replay playback follows the current step. */
function placeCanvas(canvas, labels, d, L) {
  const { W, CX } = GEO;
  // A replaced canvas reads scrollLeft as 0: recording it would reset the user's scroll.
  if (!canvas.isConnected) return;
  if (fx.scroll && fx.scroll.run === d.summary.id) canvas.scrollLeft = fx.scroll.left;
  else {
    const open = d.tasks.filter((t) => t.status !== "done" && t.status !== "dropped").map((t) => L.pos.get(t.id)).filter(Boolean).map((p) => p.x);
    canvas.scrollLeft = open.length ? Math.max(0, Math.min(...open) - W - CX) : canvas.scrollWidth;
  }
  const p = fx.follow && fx.follow.run === d.summary.id ? L.pos.get(fx.follow.task) : null;
  fx.follow = null;
  if (p && (p.x < canvas.scrollLeft + 60 || p.x + W > canvas.scrollLeft + canvas.clientWidth - 60)) {
    canvas.scrollTo({ left: Math.max(0, p.x - canvas.clientWidth / 2 + W / 2), behavior: motionOn() ? "smooth" : "auto" });
  }
  fx.scroll = { run: d.summary.id, left: canvas.scrollLeft };
  labels.setAttribute("transform", "translate(" + canvas.scrollLeft + ",0)");
}

// ---------- panel, caption and player ----------
function flowSteps() { return (ui.detail && ui.detail.flow_steps) || []; }
function taskTitle(id) {
  const t = (ui.detail ? ui.detail.tasks : []).find((x) => x.id === id);
  return t ? t.title : id || "—";
}
function stepText(st) {
  const task = taskTitle(st.task), kind = st.kind || "agent";
  switch (st.type) {
    case "task.added": return tr("step.added", { task: st.title || task, owner: ownerName(st.owner) });
    case "task.status":
      if (st.verdict === "needs_changes") return tr("step.returned", { task });
      if (st.verdict === "passed") return tr("step.passed", { task });
      if (st.status === "rework") return st.by ? tr("step.reworkBy", { by: taskTitle(st.by), task }) : tr("step.rework", { task });
      return tr("step.status", { task, status: TASK_LABEL[st.status] });
    case "agent.dispatched": return st.resumed ? tr("step.resumed", { kind, task }) : tr("step.dispatched", { kind, task });
    case "agent.exited": return st.status === "succeeded" ? tr("step.exitOk", { kind, task }) : tr("step.exitFail", { kind, task });
    case "phase.marked": return tr("step.phase", { phase: PHASE_LABEL[st.phase] });
    default: return st.type;
  }
}
function replayCaption(d) {
  const cap = caption(d), st = flowSteps()[ui.replay.step - 1];
  return st ? { step: cap.step, text: stepText(st), note: st.note || null } : { step: cap.step, text: tr("step.start"), note: null };
}
function flowPanel(d, canvas) {
  const cap = ui.replay ? replayCaption(d) : caption(d);
  return h("section", { class: "panel", "aria-label": tr("workflow") },
    h("div", { class: "flow-head" }, h("h2", { class: "label" }, tr("workflow")),
      flowSteps().length && !ui.replay ? h("button", { class: "tool", style: "margin-left:8px", "data-play": true, "aria-pressed": "false", onclick: togglePlay }, icon("play"), tr("replay")) : null,
      d.decisions.length ? h("aside", { class: "card", "aria-label": tr("decisionsAria") }, h("h3", {}, tr("decisions")),
        h("ol", {}, d.decisions.map((x) => h("li", {}, h("span", { class: "id" }, x.ref), h("span", { class: "txt", title: x.note }, x.note))))) : null),
    canvas,
    ui.replay ? renderPlayer(d) : null,
    h("div", { class: "caption", "aria-live": "polite" }, cap.step ? h("span", { class: "step" }, cap.step) : null, h("span", { class: "what" }, cap.text),
      cap.note ? h("span", { class: "note", title: cap.note }, cap.note) : null));
}
function renderPlayer(d) {
  const total = flowSteps().length, at = ui.replay.step;
  const count = h("span", {}, at + " / " + total);
  return h("div", { class: "replay" },
    h("button", { class: "tool icon", "data-play": true, "aria-pressed": ui.playing ? "true" : "false", "aria-label": ui.playing ? tr("pause") : tr("play"), title: ui.playing ? tr("pause") : tr("play"), onclick: togglePlay }, icon(ui.playing ? "pause" : "play")),
    h("button", { class: "tool icon", "aria-label": tr("stepBack"), title: tr("stepBack"), disabled: at <= 0, onclick: () => { pausePlay(); seekSafe(at - 1, false); } }, icon("prev")),
    h("button", { class: "tool icon", "aria-label": tr("stepForward"), title: tr("stepForward"), disabled: at >= total, onclick: () => { pausePlay(); seekSafe(at + 1, true); } }, icon("next")),
    h("span", {}, d.as_of ? clock(d.as_of) : "–"),
    h("input", { type: "range", min: 0, max: total, value: at, "aria-label": tr("replayPosition"),
      oninput: (e) => { if (ui.playing) { pausePlay(); showPaused(); } else ui.seekSeq += 1; count.textContent = e.target.value + " / " + total; },
      onchange: (e) => seekSafe(Number(e.target.value), false) }),
    count,
    h("span", { class: "speed", role: "group", "aria-label": tr("speed") }, SPEEDS.map((v) =>
      h("button", { "aria-pressed": ui.speed === v ? "true" : "false", onclick: () => { ui.speed = v; render(); } }, v + "×"))),
    h("button", { class: "tool", onclick: () => { stopReplay(); render(); } }, tr("backToLive")));
}

// ---------- replay ----------
function pausePlay() {
  if (ui.playTimer) clearTimeout(ui.playTimer);
  ui.playTimer = null;
  ui.playing = null;
  // An answer still in flight belongs to the playback that was just paused.
  ui.seekSeq += 1;
}
/** Shows the play button as paused without rebuilding the view (used while the scrubber is dragged). */
function showPaused() {
  const button = document.querySelector("[data-play]");
  if (!button) return;
  button.setAttribute("aria-pressed", "false");
  button.setAttribute("aria-label", tr("play"));
  put(button, icon("play"));
}
function seekSafe(step, arm) {
  const seq = ui.seekSeq + 1, run = ui.run;
  seek(step, arm).catch(() => {
    // Only the latest request for this run may end the replay.
    if (seq === ui.seekSeq && run === ui.run) { stopReplay(); render(); }
  });
}
function stopReplay() { pausePlay(); ui.seekSeq += 1; ui.replay = null; }
/** Shows the run as of flow step k; an answer overtaken by a newer request, a run switch or leaving replay is dropped. */
async function seek(k, arm) {
  const list = flowSteps(), step = Math.max(0, Math.min(list.length, k));
  const until = step === 0 ? 0 : list[step - 1].index;
  const seq = ++ui.seekSeq, run = ui.run;
  const detail = await loadAt(until);
  if (seq !== ui.seekSeq || run !== ui.run) return false;
  ui.replay = { step, until, detail };
  render(arm);
  return true;
}
/** Wait before showing the step after k: short for a registration, long for a change. */
function stepDelay(k) {
  const next = flowSteps()[k];
  return (next && next.type === "task.added" ? 420 : 950) / ui.speed;
}
async function togglePlay() {
  if (ui.playing) { pausePlay(); render(); return; }
  const total = flowSteps().length;
  let k = ui.replay && ui.replay.step < total ? ui.replay.step : 0;
  const token = {};
  ui.playing = token;
  const fail = () => { if (ui.playing === token) { stopReplay(); render(); } };
  const step = async () => {
    k += 1;
    let shown = false;
    try { shown = await seek(k, true); } catch (err) { fail(); return; }
    if (ui.playing !== token || !shown) return;
    if (k < total) ui.playTimer = setTimeout(step, stepDelay(k));
    else { ui.playing = null; render(); }
  };
  if (k === 0) {
    // Start from an empty graph, so the first steps show as transitions.
    try { if (!(await seek(0, false)) || ui.playing !== token) return; } catch (err) { fail(); return; }
  }
  ui.playTimer = setTimeout(step, k === 0 ? 400 : 0);
  render();
}
document.addEventListener("keydown", (e) => {
  if (e.code !== "Space" || !ui.replay || e.target !== document.body) return;
  e.preventDefault();
  togglePlay();
});
`;
