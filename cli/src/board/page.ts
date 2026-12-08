// The board page: one self-contained HTML document (inline CSS and script, no
// network requests other than this server's own API). Everything rendered from
// run data goes through DOM APIs and textContent; see cli/test/board-page.test.ts.

import { faviconHref, markInline } from "./brand.js";
import { FLOW_SCRIPT, FLOW_STYLE } from "./page-flow.js";
import { SPEC_SCRIPT, SPEC_STYLE } from "./page-spec.js";
import { BOARD_STRINGS } from "./strings.js";

const STYLE = String.raw`
:root {
  color-scheme: light;
  --bg: #fafafa; --panel: #ffffff; --line: #eaeaea; --lane-fill: #fcfcfc; --lane-line: #e5e5e5;
  --text: #0a0a0a; --text-2: #666666; --text-3: #999999;
  --accent: #0070f3; --accent-soft: rgba(0, 112, 243, 0.06);
  --run-fill: #ffffff; --run: #0070f3; --done-fill: #ffffff; --done: #0a0a0a;
  --wait-fill: #fff8eb; --wait: #f5a623; --check-fill: #ffffff; --check: #7c7c7c;
  --rework-fill: #fff4ed; --rework: #f76b15; --fail-fill: #fff0f0; --fail: #e5484d;
  --idle-fill: #f2f2f2; --idle: #c7c7c7; --edge: #d4d4d4; --edge-done: #a3a3a3; --pass: #18794e; --shadow: 0 1px 2px rgba(0, 0, 0, 0.04);
  --mono: ui-monospace, "Cascadia Code", "SF Mono", Menlo, Consolas, monospace;
  --sans: system-ui, -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
}
:root[data-theme="dark"] {
  color-scheme: dark;
  --bg: #000000; --panel: #0a0a0a; --line: #1f1f1f; --lane-fill: #050505; --lane-line: #222222;
  --text: #ededed; --text-2: #a1a1a1; --text-3: #666666;
  --accent: #3291ff; --accent-soft: rgba(50, 145, 255, 0.10);
  --run-fill: #0a0a0a; --run: #3291ff; --done-fill: #0a0a0a; --done: #ededed;
  --wait-fill: rgba(245, 166, 35, 0.10); --check-fill: #0a0a0a; --check: #8f8f8f;
  --rework-fill: rgba(247, 107, 21, 0.10); --fail-fill: rgba(229, 72, 77, 0.10);
  --idle-fill: #1a1a1a; --idle: #444444; --edge: #333333; --edge-done: #5c5c5c; --pass: #4cc38a; --shadow: none;
}
* { box-sizing: border-box; }
html, body { margin: 0; min-height: 100%; }
body { font: 14px/1.5 var(--sans); color: var(--text); background: var(--bg); }
button { font: inherit; color: inherit; }
.mono { font-family: var(--mono); }
.app { display: grid; grid-template-columns: 264px minmax(0, 1fr); gap: 16px; padding: 16px; min-height: 100vh; }
.panel { background: var(--panel); border: 1px solid var(--line); border-radius: 8px; box-shadow: var(--shadow); }
.rail { display: flex; flex-direction: column; gap: 12px; position: sticky; top: 16px; height: calc(100vh - 32px); }
.brand { display: flex; align-items: center; gap: 10px; padding: 14px 16px; }
.brand .logo { width: 20px; height: 20px; flex: none; color: var(--text); }
.brand b { font-size: 16px; }
.brand .project { margin-left: auto; min-width: 0; max-width: 60%; }
.brand .project > * { display: inline-flex; align-items: center; gap: 5px; max-width: 100%; padding: 2px 6px; border-radius: 6px; font: 11.5px var(--mono); color: var(--text-2); text-decoration: none; }
.brand .project a:hover { background: var(--idle-fill); color: var(--text); }
.brand .project svg { width: 13px; height: 13px; flex: none; color: var(--text-3); }
.brand .project span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.runs { flex: 1; overflow: auto; padding: 8px; display: flex; flex-direction: column; gap: 6px; }
.label { margin: 0; font: 600 11px var(--sans); letter-spacing: .06em; text-transform: uppercase; color: var(--text-3); }
.runs .label { margin: 6px 8px 4px; }
.rail-tabs { display: flex; gap: 4px; padding: 4px; margin-bottom: 4px; border-radius: 8px; background: var(--idle-fill); }
.rail-tab { flex: 1; display: inline-flex; align-items: center; justify-content: center; gap: 6px; border: 0; background: none; border-radius: 6px; padding: 6px 8px; font: 600 12.5px var(--sans); color: var(--text-2); cursor: pointer; }
.rail-tab[aria-selected="true"] { background: var(--panel); color: var(--text); box-shadow: var(--shadow); }
.rail-tab .n { font: 500 11px var(--mono); color: var(--text-3); }
.rail-tab .wait { font: 700 10.5px var(--mono); color: #fff; background: var(--wait); border-radius: 999px; padding: 0 6px; }
.run-item { text-align: left; border: 1px solid transparent; background: none; border-radius: 8px; padding: 10px 12px; cursor: pointer; }
.run-item:hover { background: var(--accent-soft); }
.run-item[aria-current="true"] { border-color: var(--line); background: var(--panel); box-shadow: var(--shadow); }
.run-item .row { display: flex; align-items: center; gap: 8px; }
.run-item .name { font-weight: 600; font-size: 13px; flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.run-item .meta { color: var(--text-2); font-size: 11.5px; margin-top: 6px; display: flex; justify-content: space-between; }
.meter { height: 3px; border-radius: 3px; background: var(--idle-fill); margin-top: 8px; overflow: hidden; }
.meter > i { display: block; height: 100%; border-radius: 3px; background: var(--done); }
.conn { padding: 10px 16px; font-size: 11.5px; color: var(--text-2); display: flex; align-items: center; gap: 8px; }
.pulse { width: 8px; height: 8px; border-radius: 50%; background: var(--done); position: relative; }
.pulse.off { background: var(--fail); }
html[data-motion="live"] .pulse:not(.off)::after { content: ""; position: absolute; inset: -4px; border-radius: 50%; border: 1.5px solid var(--done); animation: ping 2s ease-out infinite; }
@keyframes ping { from { opacity: .7; transform: scale(.6); } to { opacity: 0; transform: scale(1.6); } }
.tok { display: inline-flex; align-items: center; gap: 6px; font: 600 11.5px var(--sans); padding: 2px 8px 2px 6px; border-radius: 999px; border: 1px solid var(--c); background: var(--f); white-space: nowrap; }
.tok svg { width: 13px; height: 13px; flex: none; color: var(--c); }
.tok.bare { border: 0; background: none; padding: 0; }
.s-done { --c: var(--done); --f: var(--done-fill); }
.s-running { --c: var(--run); --f: var(--run-fill); }
.s-checking { --c: var(--check); --f: var(--check-fill); }
.s-waiting-user { --c: var(--wait); --f: var(--wait-fill); }
.s-rework { --c: var(--rework); --f: var(--rework-fill); }
.s-failed { --c: var(--fail); --f: var(--fail-fill); }
.s-ready, .s-idle, .s-planned, .s-dropped { --c: var(--idle); --f: transparent; }
.s-planned { border-style: dashed; }
.main { display: flex; flex-direction: column; gap: 16px; min-width: 0; }
.top { padding: 16px 20px; }
.top-row { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.top h1 { margin: 0; font-size: 22px; font-weight: 650; }
.tools { margin-left: auto; display: flex; gap: 8px; }
.tool { display: inline-flex; align-items: center; gap: 6px; border: 1px solid var(--line); background: var(--panel); border-radius: 8px; padding: 6px 11px; font-size: 12px; cursor: pointer; }
.tool[aria-pressed="true"] { border-color: var(--accent); color: var(--accent); background: var(--accent-soft); }
.tool svg { width: 14px; height: 14px; }
.phases { display: grid; grid-template-columns: repeat(6, 1fr); gap: 6px; margin: 16px 0 0; padding: 0; list-style: none; }
.phases li { font-size: 11.5px; color: var(--text-3); padding-top: 8px; position: relative; }
.phases li::before { content: ""; position: absolute; top: 0; left: 0; right: 0; height: 3px; border-radius: 3px; background: var(--idle-fill); }
.phases li.past { color: var(--text-2); }
.phases li.past::before { background: var(--done); }
.phases li.now { color: var(--text); font-weight: 700; }
.phases li.now::before { background: var(--run); }
html[data-motion="live"] .phases li.now::before { background-image: linear-gradient(90deg, var(--run), var(--accent-soft), var(--run)); background-size: 200% 100%; animation: sweep 2.4s linear infinite; }
@keyframes sweep { from { background-position: 0 0; } to { background-position: -200% 0; } }
.phases .n { color: var(--text-3); margin-right: 6px; }
.progress { display: inline-flex; align-items: center; gap: 10px; font-size: 12px; color: var(--text-2); }
.progress .meter { width: 140px; margin: 0; }
.ask { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin-top: 14px; padding: 10px 12px; border-radius: 8px; border: 1px solid var(--wait); background: var(--wait-fill); }
.ask button { border: 1px solid var(--wait); background: var(--panel); border-radius: 8px; padding: 3px 10px; cursor: pointer; font-size: 13px; }
.warn { margin-top: 10px; font-size: 12px; color: var(--text-2); display: flex; gap: 8px; align-items: center; }
.lower { display: grid; grid-template-columns: minmax(0, 1fr) 440px; gap: 16px; align-items: start; }
.tasks { padding: 14px 0 6px; }
.tasks .label { padding: 0 18px 10px; }
.task-row { display: grid; grid-template-columns: 150px minmax(0, 1fr) 96px 118px 64px; gap: 12px; align-items: center; padding: 9px 18px; border-top: 1px solid var(--line); cursor: pointer; }
.task-row:hover { background: var(--accent-soft); }
.task-row[aria-selected="true"] { background: var(--accent-soft); box-shadow: inset 3px 0 0 var(--accent); }
.task-row .t { min-width: 0; }
.task-row .t b { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; font-weight: 600; font-size: 13.5px; overflow: hidden; }
.task-row .t span { font: 11.5px var(--mono); color: var(--text-3); }
.task-row .c { font: 11.5px var(--mono); color: var(--text-2); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.task-row.closed b { color: var(--text-2); font-weight: 500; }
.side { overflow: hidden; position: sticky; top: 16px; max-height: calc(100vh - 32px); display: flex; flex-direction: column; }
.side-head { display: flex; align-items: flex-start; gap: 10px; padding: 14px 16px 12px; border-bottom: 1px solid var(--line); }
.side-head h2 { margin: 0; font-size: 15px; flex: 1; }
.x { border: 0; background: none; cursor: pointer; color: var(--text-2); font-size: 18px; line-height: 1; }
.side-body { overflow: auto; padding: 6px 0 12px; }
.facts { display: grid; grid-template-columns: 70px 1fr; gap: 6px 10px; padding: 10px 16px; font-size: 13px; }
.facts dt { font-size: 11.5px; color: var(--text-3); padding-top: 2px; }
.facts dd { margin: 0; overflow-wrap: anywhere; }
.files { display: flex; flex-wrap: wrap; gap: 6px; padding: 4px 16px 10px; }
.file { border: 1px solid var(--line); background: var(--panel); border-radius: 6px; padding: 3px 9px; font: 11.5px var(--mono); color: var(--run); cursor: pointer; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.lane { margin: 10px 12px 0; border: 1px solid var(--line); border-radius: 8px; overflow: hidden; }
.lane.live { border-color: var(--run); }
.lane-head { display: flex; align-items: center; gap: 8px; padding: 10px 12px; flex-wrap: wrap; }
.lane-head .role { font-weight: 650; font-size: 13px; }
.vendor { font: 11px var(--mono); padding: 1px 7px; border-radius: 6px; background: var(--accent-soft); color: var(--text-2); }
.lane-head .time { margin-left: auto; font: 12px var(--mono); color: var(--text-2); font-variant-numeric: tabular-nums; }
.lane-head .task { width: 100%; font: 11px var(--mono); color: var(--text-3); }
.lane-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; padding: 0 12px 8px; font: 11.5px var(--mono); color: var(--text-2); }
.lane-meta .model { color: var(--text); border: 1px solid var(--line); border-radius: 6px; padding: 1px 7px; background: var(--panel); }
.lane-meta .model.default { color: var(--text-3); border-style: dashed; }
.lane .scan { height: 2px; background: linear-gradient(90deg, transparent, var(--run), transparent) no-repeat; background-size: 40% 100%; }
html[data-motion="live"] .lane .scan { animation: scan 1.6s linear infinite; }
@keyframes scan { from { background-position: -40% 0; } to { background-position: 140% 0; } }
.feed { list-style: none; margin: 0; padding: 4px 0 8px; max-height: 300px; overflow: auto; border-top: 1px solid var(--line); }
.feed li { display: grid; grid-template-columns: 56px 18px minmax(0, 1fr) 14px; gap: 6px; padding: 3px 12px; font-size: 12.5px; align-items: start; }
.feed li.d { cursor: pointer; }
.feed li:hover { background: var(--accent-soft); }
.feed .at { font: 11px var(--mono); color: var(--text-3); padding-top: 1px; }
.feed .k svg { width: 14px; height: 14px; color: var(--text-3); margin-top: 2px; }
.feed .s { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.feed .s.code { font: 12px var(--mono); }
.feed .st svg { width: 12px; height: 12px; margin-top: 3px; color: var(--c); }
.feed pre { grid-column: 1 / -1; margin: 2px 0 6px 62px; padding: 8px 10px; border-radius: 6px; background: var(--bg); font: 11.5px/1.5 var(--mono); white-space: pre-wrap; overflow-wrap: anywhere; max-height: 220px; overflow: auto; }
.muted { color: var(--text-3); font-size: 12.5px; padding: 10px 16px; }
.sheet-wrap { position: fixed; inset: 0; background: rgba(0, 0, 0, 0.3); display: none; justify-content: flex-end; z-index: 20; }
.sheet-wrap.open { display: flex; }
.sheet { width: min(760px, 94vw); height: 100%; background: var(--panel); border-left: 1px solid var(--line); display: flex; flex-direction: column; }
.sheet pre { flex: 1; margin: 0; padding: 18px; overflow: auto; font: 12.5px/1.6 var(--mono); white-space: pre-wrap; overflow-wrap: anywhere; }
.sheet .note { padding: 8px 18px; border-top: 1px solid var(--line); font: 11.5px var(--mono); color: var(--text-3); }
.empty { display: grid; place-items: center; min-height: 60vh; text-align: center; color: var(--text-2); }
.empty code { font-family: var(--mono); border: 1px solid var(--line); padding: 3px 8px; border-radius: 6px; }
html[data-motion="still"] *, html[data-hidden] *, html[data-hidden] *::before, html[data-hidden] *::after { animation-play-state: paused !important; }
html[data-motion="still"] .edge.live { animation: none; }
@media (max-width: 1180px) {
  .app { grid-template-columns: 1fr; }
  .rail { position: static; height: auto; }
  .runs { flex-direction: row; overflow-x: auto; }
  .run-item { min-width: 210px; }
  .lower { grid-template-columns: 1fr; }
  .side { position: static; max-height: none; }
  .card { width: auto; }
  .task-row { grid-template-columns: 130px minmax(0, 1fr) 80px; }
  .task-row .c + .c { display: none; }
}
`;

const SCRIPT = String.raw`
"use strict";
const PHASES = ["plan", "signoff", "build", "review", "ci", "merge"];
const LANG = (() => {
  let stored = null;
  try { stored = localStorage.getItem("fenrir-board-lang"); } catch (e) { /* storage may be unavailable */ }
  if (stored && STRINGS[stored]) return { value: stored };
  const wanted = (navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language || "en"]).map((l) => l.toLowerCase().split("-")[0]);
  return { value: wanted.find((l) => STRINGS[l]) || "en" };
})();
/** A server message ({ code, vars }) in the current language; unknown codes show the code. */
function message(m) { const key = "msg." + m.code; return tr(key, m.vars); }
/** UI text in the current language; {name} placeholders take vars. */
function tr(key, vars) {
  let text = (STRINGS[LANG.value] && STRINGS[LANG.value][key]) || STRINGS.en[key] || key;
  for (const [k, v] of Object.entries(vars || {})) text = text.split("{" + k + "}").join(String(v));
  return text;
}
const labels = (prefix) => new Proxy({}, { get: (_, key) => tr(prefix + "." + String(key)) });
const PHASE_LABEL = labels("phase"), TASK_LABEL = labels("task"), RUN_LABEL = labels("run"), LANE_LABEL = labels("lane"), VERB = labels("verb"), KIND_LABEL = labels("kind"), STATE_LABEL = labels("state"), VERDICT_LABEL = labels("verdict"), OWNER_LABEL = labels("owner"), EDGE_LABEL = labels("edge");
const LANE_TOKEN = { starting: "running", running: "running", succeeded: "done", failed: "failed" };
const ICONS = {
  done: "M4 8.5l2.5 2.5L12 5.5", running: "M5.5 4.5v7l6-3.5z", checking: "M7 3.5a3.5 3.5 0 1 1 0 7 3.5 3.5 0 0 1 0-7zM9.6 9.6L12.5 12.5",
  "waiting-user": "M8 4v5M8 11.5v.5", rework: "M4.5 6A4 4 0 1 1 4 9.5M4.5 3v3h3", failed: "M5 5l6 6M11 5l-6 6",
  ready: "M8 4.5a3.5 3.5 0 1 1 0 7 3.5 3.5 0 0 1 0-7z", planned: "M8 4.5a3.5 3.5 0 1 1 0 7 3.5 3.5 0 0 1 0-7z", dropped: "M4.5 8h7",
  idle: "M8 4.5a3.5 3.5 0 1 1 0 7 3.5 3.5 0 0 1 0-7z", command: "M3.5 5l3 3-3 3M8 11.5h4.5", file_change: "M4 12l.6-2.6L10.5 3.5l2 2L6.6 11.4zM9.5 4.5l2 2",
  tool: "M10.5 3.5a2.8 2.8 0 0 0-3.4 3.6L3.5 10.7l1.8 1.8 3.6-3.6a2.8 2.8 0 0 0 3.6-3.4l-1.7 1.7-1.6-.4-.4-1.6z",
  message: "M3.5 4.5h9v6h-5l-3 2.5v-2.5h-1z",
  sun: "M8 5.5a2.5 2.5 0 1 1 0 5 2.5 2.5 0 0 1 0-5zM8 1.5v1.5M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1 1M11.6 11.6l1 1M3.4 12.6l1-1M11.6 4.4l1-1",
  wave: "M1.5 8c1.5-3 3-3 4.5 0s3 3 4.5 0 3-3 4.5 0", play: "M5 3.5v9l7.5-4.5z", pause: "M5.5 4v8M10.5 4v8",
  prev: "M10 3.5L5.5 8l4.5 4.5", next: "M6 3.5L10.5 8 6 12.5",
  ext: "M9 3.5h3.5V7M12.5 3.5L7.5 8.5M11 9.5v3H3.5V5h3", folder: "M2.5 4.5h4l1.5 1.5h5.5v6.5h-11z", warn: "M8 3l5.5 9.5h-11zM8 7v2.5M8 11v.3",
  clock: "M8 3.5a4.5 4.5 0 1 1 0 9 4.5 4.5 0 0 1 0-9zM8 5.5V8l1.8 1.2", inbox: "M3 9.5l1.5-5h7l1.5 5v3H3zM3 9.5h3l.7 1.3h2.6l.7-1.3h3",
  gh: "M6 12.5c-2.5.8-2.5-1.3-3.5-1.5M9.5 14v-2a1.7 1.7 0 0 0-.5-1.4c1.7-.2 3.5-.8 3.5-3.7a2.9 2.9 0 0 0-.8-2 2.7 2.7 0 0 0 0-2s-.6-.2-2.1.8a7.2 7.2 0 0 0-3.8 0C4.3 2.7 3.7 2.9 3.7 2.9a2.7 2.7 0 0 0 0 2 2.9 2.9 0 0 0-.8 2c0 2.9 1.8 3.5 3.5 3.7a1.7 1.7 0 0 0-.5 1.4v2",
};
const SVG = "http://www.w3.org/2000/svg";

function icon(name, label) {
  const svg = document.createElementNS(SVG, "svg");
  for (const [k, v] of Object.entries({ viewBox: "0 0 16 16", fill: "none", stroke: "currentColor", "stroke-width": "1.7", "stroke-linecap": "round", "stroke-linejoin": "round" })) svg.setAttribute(k, v);
  if (label) { svg.setAttribute("role", "img"); svg.setAttribute("aria-label", label); } else svg.setAttribute("aria-hidden", "true");
  const p = document.createElementNS(SVG, "path");
  p.setAttribute("d", ICONS[name] || ICONS.idle);
  if (name === "planned") p.setAttribute("stroke-dasharray", "2 2");
  svg.append(p);
  return svg;
}
function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}
/** Replaces el's children; null, undefined and false are skipped (never shown as text). */
function put(el, ...children) {
  el.replaceChildren(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}
function s(tag, attrs, ...children) {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v); else el.setAttribute(k, String(v));
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}
function tok(status, label) { return h("span", { class: "tok s-" + status }, icon(status), label); }
function dur(ms) {
  if (!isFinite(ms) || ms < 0) return "–";
  const sec = Math.round(ms / 1000), m = Math.floor(sec / 60), hr = Math.floor(m / 60);
  if (hr) return hr + "h " + (m % 60) + "m";
  if (m) return m + "m " + String(sec % 60).padStart(2, "0") + "s";
  return sec + "s";
}
function ago(iso, now) {
  if (!iso) return "–";
  const d = (now - Date.parse(iso)) / 1000;
  if (d < 60) return tr("ago.now");
  if (d < 3600) return tr("ago.m", { n: Math.floor(d / 60) });
  if (d < 86400) return tr("ago.h", { n: Math.floor(d / 3600) });
  return tr("ago.d", { n: Math.floor(d / 86400) });
}
function clock(iso) { return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }); }
function short(text, n) { return text.length > n ? text.slice(0, n - 1) + "…" : text; }
/** Cuts text to about units narrow characters for SVG labels; wide (CJK) characters count as two. */
function fit(text, units) {
  let used = 0, out = "";
  for (const ch of text) {
    const width = ch.codePointAt(0) > 0x2e7f ? 2 : 1;
    if (used + width > units - 1) return out + "…";
    out += ch; used += width;
  }
  return out;
}
function runStatusKey(status) { return status === "active" ? "running" : status; }

// ---------- data: live stream, replay and files ----------
const ui = { railTab: null, overview: null, view: "run", run: null, spec: null, seen: false, detail: null, specDetail: null, showDone: null, task: null, online: false, replay: null, playing: null, playTimer: null, seekSeq: 0, source: null, speed: 1 };
function streamQuery() {
  if (ui.view === "spec" && ui.spec !== null) return "?spec=" + ui.spec;
  return ui.view === "run" && ui.run ? "?run=" + encodeURIComponent(ui.run) : "";
}
/** Whether the selected item is in the overview. */
function selectionExists(o) {
  if (ui.view === "spec") return o.specs.some((sp) => sp.number === ui.spec);
  if (ui.view === "loose") return o.loose.length > 0;
  return ui.run !== null && o.runs.some((r) => r.id === ui.run);
}
/** Keeps the selection unless it vanished after being shown or none was made; returns true when it switched. */
function reconcileSelection(o) {
  if (selectionExists(o)) { ui.seen = true; return false; }
  const named = ui.view === "spec" ? ui.spec !== null : ui.view === "run" ? ui.run !== null : true;
  if (named && !ui.seen) return false;
  const next = o.runs.find((r) => r.id === o.current_run) || o.runs[0];
  if (next) { selectRun(next.id); return true; }
  const spec = o.specs[0];
  if (spec) { selectSpec(spec.number); return true; }
  return false;
}
function connect() {
  if (ui.source) ui.source.close();
  const source = new EventSource("/api/events" + streamQuery());
  ui.source = source;
  source.addEventListener("open", () => { ui.online = true; renderConn(); });
  source.addEventListener("error", () => { ui.online = false; renderConn(); });
  source.addEventListener("overview", (e) => {
    ui.overview = JSON.parse(e.data);
    if (reconcileSelection(ui.overview)) return;
    if (ui.replay && !selectionExists(ui.overview)) stopReplay();
    // During replay only the run list changes; the replayed view stays as it is.
    if (ui.replay) renderRail(); else render();
  });
  source.addEventListener("run", (e) => {
    const detail = JSON.parse(e.data);
    if (ui.view !== "run" || detail.summary.id !== ui.run) return;
    ui.detail = detail;
    // A live update may animate what changed; other renders only redraw.
    if (!ui.replay) render(true);
  });
  source.addEventListener("spec", (e) => {
    const detail = JSON.parse(e.data);
    if (ui.view !== "spec" || detail.spec.number !== ui.spec) return;
    ui.specDetail = detail;
    render(true);
  });
}
function select(view, hash) {
  ui.view = view; ui.detail = null; ui.specDetail = null; ui.task = null; ui.showDone = null; stopReplay(); resetEffects();
  ui.seen = ui.overview ? selectionExists(ui.overview) : false;
  history.replaceState(null, "", hash);
  connect();
  render();
}
function selectRun(id) { ui.run = id; ui.spec = null; select("run", "#run=" + encodeURIComponent(id)); }
function selectSpec(n) { ui.spec = n; ui.run = null; select("spec", "#spec=" + n); }
function selectLoose() { ui.run = null; ui.spec = null; select("loose", "#unfiled"); }
async function loadAt(until) {
  const res = await fetch("/api/runs/" + encodeURIComponent(ui.run) + "?until=" + until);
  if (!res.ok) throw new Error("replay request failed: " + res.status);
  return res.json();
}
async function openFile(path) {
  const wrap = document.getElementById("sheet");
  const close = () => wrap.classList.remove("open");
  const show = (body, note) => put(wrap, h("div", { class: "sheet" },
    h("div", { class: "side-head" }, h("h2", { class: "mono", style: "font-size:13px" }, path), h("button", { class: "x", "aria-label": tr("closeFile"), onclick: close }, "×")),
    h("pre", {}, body), note ? h("div", { class: "note" }, note) : null));
  wrap.onclick = (e) => { if (e.target === wrap) close(); };
  show(tr("loading"));
  wrap.classList.add("open");
  try {
    const res = await fetch("/api/runs/" + encodeURIComponent(ui.run) + "/file?path=" + encodeURIComponent(path));
    const data = await res.json();
    if (!res.ok) { show(data.error || tr("fileError")); return; }
    show(data.content, data.truncated ? tr("fileTruncated", { n: data.content.length, size: data.size }) : null);
  } catch (err) {
    show(tr("fileErrorWith", { msg: err.message }));
  }
}

// ---------- caption ----------
function caption(d) {
  const sum = d.summary, idx = sum.phase ? PHASES.indexOf(sum.phase) : -1;
  const step = idx >= 0 ? String(idx + 1).padStart(2, "0") + " " + PHASE_LABEL[sum.phase] : "";
  if (sum.waiting.length) return { step, text: tr("cap.waiting", { list: sum.waiting.map((w) => w.title).join(" · ") }) };
  const live = d.lanes.filter((l) => l.status === "running" || l.status === "starting");
  if (live.length) {
    const lane = live[live.length - 1], a = lane.activities[lane.activities.length - 1];
    return { step, text: a ? tr("cap.activity", { role: lane.role, kind: lane.kind, verb: VERB[a.kind], what: short(a.summary, 90) }) : tr("cap.started", { role: lane.role, kind: lane.kind }) };
  }
  const running = d.tasks.find((t) => t.status === "running");
  if (running) return { step, text: tr("cap.working", { owner: running.owner, title: running.title }) };
  if (sum.status === "done") return { step, text: sum.counts.total ? tr("cap.allDone", { n: sum.counts.total }) : tr("cap.agentsDone", { n: sum.lanes }) };
  return { step, text: sum.updated_at ? tr("cap.last", { when: ago(sum.updated_at, nowFor(d)) }) : tr("cap.nothing") };
}
function nowFor(d) { return d && d.as_of ? Date.parse(d.as_of) : Date.now(); }

// ---------- render ----------
/** Rebuilds the view; arm lets the graph animate what changed since it was last shown. */
function render(arm) {
  renderRail();
  renderConn();
  const main = document.getElementById("main");
  const d = ui.replay ? ui.replay.detail : ui.detail;
  if (!ui.overview) { put(main); return; }
  if (!selectionExists(ui.overview) && !ui.seen && (ui.view === "spec" || ui.run !== null)) { renderWaiting(main); return; }
  if (ui.view === "spec") { renderSpecView(main, arm === true); return; }
  if (ui.view === "loose") { renderLoose(main); return; }
  if (!ui.overview.runs.length && !ui.overview.specs.length) {
    put(main, h("div", { class: "panel empty" }, h("div", {}, h("p", {}, tr("noRuns")), h("code", {}, "fenrir mark --run <id> plan"))));
    return;
  }
  if (!d) { put(main, h("div", { class: "panel empty" }, h("p", {}, tr("loading")))); return; }
  if (ui.task && !d.tasks.some((t) => t.id === ui.task)) ui.task = null;
  put(main, renderTop(d), d.tasks.length || d.event_count || ui.replay ? renderFlow(d, arm === true) : null, renderLower(d));
}
function renderRail() {
  renderProject();
  const box = document.getElementById("runs");
  const runs = ui.overview ? ui.overview.runs : [];
  const tab = railTab();
  if (tab === "specs" && ui.overview) { put(box, railTabs(), specRail()); return; }
  put(box, railTabs(), ...runs.map((r) => {
    const st = runStatusKey(r.status), c = r.counts;
    const pct = c.total ? Math.round(c.done / c.total * 100) : r.status === "done" ? 100 : 0;
    return h("button", { class: "run-item", "aria-current": ui.view === "run" && r.id === ui.run ? "true" : "false", onclick: () => selectRun(r.id) },
      h("div", { class: "row" }, h("span", { class: "name", title: r.id }, r.id), h("span", { class: "tok bare s-" + st, title: RUN_LABEL[r.status] }, icon(st, RUN_LABEL[r.status]))),
      h("div", { class: "meter", role: "img", "aria-label": tr("tasksDoneAria", { done: c.done, total: c.total }) }, h("i", { style: "width:" + pct + "%" })),
      h("div", { class: "meta" }, h("span", {}, r.phase ? PHASE_LABEL[r.phase] : "—"), h("span", {}, c.total ? c.done + "/" + c.total : tr("agentsCount", { n: r.lanes }))));
  }));
}
/** The rail lists runs or specs; the tab follows the selection until the user picks one. */
function railTab() { return ui.railTab || (ui.view === "run" ? "runs" : "specs"); }
function setRailTab(tab) {
  ui.railTab = tab;
  renderRail();
}
function railTabs() {
  const o = ui.overview, tab = railTab();
  const runs = o ? o.runs : [], specs = o ? o.specs.filter((sp) => sp.state === "open") : [];
  // Work waiting for the user stays visible on the tab that is not shown.
  const waitingRuns = runs.filter((r) => r.status === "waiting-user").length;
  const waitingSpecs = specs.filter((sp) => sp.waiting.length > 0).length;
  const one = (key, label, count, waiting) => h("button", { class: "rail-tab", role: "tab", "aria-selected": tab === key ? "true" : "false", onclick: () => setRailTab(key) },
    label, h("span", { class: "n" }, String(count)),
    waiting ? h("span", { class: "wait", title: tr("waitingCount", { n: waiting }), "aria-label": tr("waitingCount", { n: waiting }) }, String(waiting)) : null);
  return h("div", { class: "rail-tabs", role: "tablist", "aria-label": tr("railView") },
    one("runs", tr("runs"), runs.length, waitingRuns), one("specs", tr("specs"), specs.length, waitingSpecs));
}
/** The project next to the brand: its GitHub repository when the tracker knows it, else the directory name. */
function renderProject() {
  const box = document.getElementById("project"), o = ui.overview;
  if (!o) { put(box); return; }
  const repo = o.tracker && o.tracker.repo;
  if (repo && /^[\w.-]+\/[\w.-]+$/.test(repo)) {
    const label = tr("projectRepo", { name: repo });
    put(box, h("a", { href: GITHUB + repo, target: "_blank", rel: "noopener noreferrer", title: label, "aria-label": label }, icon("gh"), h("span", {}, repo)));
    return;
  }
  const label = tr("projectDir", { name: o.project });
  put(box, h("span", { title: label, "aria-label": label }, icon("folder"), h("span", {}, o.project)));
}
function renderConn() {
  put(document.getElementById("conn"), h("span", { class: "pulse" + (ui.online ? "" : " off") }), ui.online ? tr("live") : tr("reconnecting"));
}
function renderTop(d) {
  const sum = d.summary, idx = sum.phase ? PHASES.indexOf(sum.phase) : -1, c = sum.counts;
  const pct = c.total ? Math.round(c.done / c.total * 100) : 0;
  return h("header", { class: "panel top" },
    h("div", { class: "top-row" }, h("h1", {}, sum.id), tok(runStatusKey(sum.status), RUN_LABEL[sum.status]),
      c.total ? h("span", { class: "progress" }, h("span", {}, c.done + " / " + c.total), h("span", { class: "meter" }, h("i", { style: "width:" + pct + "%" }))) : null,
      topTools()),
    d.phases.length ? h("ol", { class: "phases", "aria-label": tr("phaseAria") }, PHASES.map((p, i) => {
      const mark = d.phases.filter((m) => m.phase === p).at(-1);
      return h("li", { class: i < idx ? "past" : i === idx ? "now" : "", "aria-current": i === idx ? "step" : null, title: mark ? clock(mark.at) + (mark.note ? " · " + mark.note : "") : null },
        h("span", { class: "n" }, String(i + 1).padStart(2, "0")), PHASE_LABEL[p]);
    })) : null,
    sum.waiting.length ? h("div", { class: "ask", role: "status" }, tok("waiting-user", TASK_LABEL["waiting-user"]),
      sum.waiting.map((t) => h("button", { onclick: () => { ui.task = t.id; render(); } }, t.title))) : null,
    sum.warnings.map((w) => h("div", { class: "warn", role: "status" }, h("span", { class: "tok bare s-rework" }, icon("rework")), message(w))));
}
function laneByKey(d, key) { return d.lanes.find((l) => l.key === key) || null; }
function renderLower(d) {
  const now = nowFor(d);
  const tasks = d.tasks.length ? h("section", { class: "panel tasks", "aria-label": tr("tasks") }, h("h2", { class: "label" }, tr("tasks")),
    d.tasks.map((t) => {
      const lane = t.current_lane ? laneByKey(d, t.current_lane) : null;
      return h("div", { class: "task-row" + (t.status === "done" || t.status === "dropped" ? " closed" : ""), role: "button", tabindex: 0,
        "aria-selected": t.id === ui.task ? "true" : "false", onclick: () => { ui.task = t.id; render(); }, onkeydown: (e) => { if (e.key === "Enter") { ui.task = t.id; render(); } } },
        h("span", {}, tok(t.status, TASK_LABEL[t.status])),
        h("span", { class: "t" }, h("b", { title: t.title }, t.title), h("span", {}, t.id + (t.after.length ? "  ← " + t.after.join(", ") : ""))),
        h("span", { class: "c" }, t.owner),
        h("span", { class: "c", title: lane ? lane.agent : null }, lane ? lane.role + " · " + lane.kind + (t.attempts.length > 1 ? " ×" + t.attempts.length : "") : "—"),
        h("span", { class: "c", title: new Date(t.last_activity_at).toLocaleString() }, ago(t.last_activity_at, now)));
    })) : h("section", { class: "panel empty", style: "min-height:200px" }, h("p", {}, tr("noTasks")));
  return h("div", { class: "lower" }, tasks, renderSide(d));
}
function renderSide(d) {
  const task = d.tasks.find((t) => t.id === ui.task);
  const lanes = task ? task.lanes.map((k) => laneByKey(d, k)).filter(Boolean) : d.lanes;
  const live = lanes.filter((l) => l.status === "running" || l.status === "starting");
  const ordered = live.concat(lanes.filter((l) => !live.includes(l)).reverse());
  const body = h("div", { class: "side-body" });
  if (task) {
    body.append(h("dl", { class: "facts" },
      h("dt", {}, tr("fact.status")), h("dd", {}, tok(task.status, TASK_LABEL[task.status])),
      h("dt", {}, tr("fact.owner")), h("dd", { class: "mono" }, task.owner),
      task.after.length ? [h("dt", {}, tr("fact.after")), h("dd", { class: "mono" }, task.after.join(", "))] : null,
      task.verdict ? [h("dt", {}, tr("fact.verdict")), h("dd", {}, tok(task.verdict === "passed" ? "done" : "rework", VERDICT_LABEL[task.verdict]))] : null,
      task.sent_back_by ? [h("dt", {}, tr("fact.sentBy")), h("dd", { class: "mono" }, task.sent_back_by)] : null,
      task.note ? [h("dt", {}, tr("fact.note")), h("dd", {}, task.note)] : null));
    if (task.refs.length) body.append(h("div", { class: "files" }, task.refs.map((p) => fileChip(d, p))));
  } else if (d.files.length) {
    body.append(h("div", { class: "files" }, d.files.filter((f) => !f.startsWith(".fenrir/runs/" + d.summary.id + "/prompts/")).map((p) => fileChip(d, p))));
  }
  if (!ordered.length) body.append(h("div", { class: "muted" }, task ? tr("noAgentForTask") : tr("noAgents")));
  for (const lane of ordered) body.append(renderLane(d, lane, !task));
  return h("aside", { class: "panel side", "aria-label": task ? tr("task") : tr("agents") },
    h("div", { class: "side-head" }, h("h2", {}, task ? task.title : tr("agents")), task ? h("button", { class: "x", "aria-label": tr("closeTask"), onclick: () => { ui.task = null; render(); } }, "×") : null),
    body);
}
function fileChip(d, path) {
  return h("button", { class: "file", title: path, onclick: () => openFile(path) }, path.replace(".fenrir/runs/" + d.summary.id + "/", ""));
}
function tokens(n) { return n >= 1e6 ? (n / 1e6).toFixed(1) + "M" : n >= 1e3 ? Math.round(n / 1e3) + "k" : String(n); }
function money(cost) { return cost.currency === "USD" ? "$" + cost.amount.toFixed(2) : cost.amount.toFixed(2) + " " + cost.currency; }
/** The lane's model and usage; the vendor default when no model is known, nothing for unreported usage. */
function laneMeta(lane) {
  const u = lane.usage, io = u && (u.input_tokens !== undefined || u.output_tokens !== undefined);
  return h("div", { class: "lane-meta" },
    h("span", { class: "model" + (lane.model ? "" : " default"), title: tr(lane.model_source === "agent" ? "model.agent" : lane.model_source === "config" ? "model.config" : "model.default") }, lane.model || tr("vendorDefault")),
    io ? h("span", { title: tr("usageTitle") }, "↑" + (u.input_tokens === undefined ? "–" : tokens(u.input_tokens)) + " ↓" + (u.output_tokens === undefined ? "–" : tokens(u.output_tokens))) : null,
    u && u.cost ? h("span", { title: tr("costTitle") }, money(u.cost)) : null);
}
function renderLane(d, lane, showTask) {
  const now = nowFor(d), live = lane.status === "running" || lane.status === "starting";
  const start = Date.parse(lane.started_at || lane.dispatched_at), end = lane.ended_at ? Date.parse(lane.ended_at) : now;
  const feed = h("ol", { class: "feed", "aria-label": tr("laneActivityAria", { role: lane.role }) });
  for (const a of lane.activities) {
    const st = a.state === "failed" ? "failed" : a.state === "completed" ? "done" : "running";
    const li = h("li", { class: a.detail ? "d" : null, title: KIND_LABEL[a.kind] },
      h("span", { class: "at" }, clock(a.at)), h("span", { class: "k" }, icon(a.kind, KIND_LABEL[a.kind])),
      h("span", { class: "s" + (a.kind === "message" ? "" : " code"), title: a.summary }, a.summary),
      h("span", { class: "st s-" + st }, a.state ? icon(st, STATE_LABEL[a.state]) : null));
    if (a.detail) li.addEventListener("click", () => { const p = li.querySelector("pre"); if (p) p.remove(); else li.append(h("pre", {}, a.detail)); });
    feed.append(li);
  }
  if (live) requestAnimationFrame(() => { feed.scrollTop = feed.scrollHeight; });
  return h("section", { class: "lane" + (live ? " live" : ""), "aria-label": tr("laneAria", { role: lane.role, n: lane.attempt }) },
    h("div", { class: "lane-head" }, h("span", { class: "role" }, lane.role), h("span", { class: "vendor" }, lane.kind),
      tok(LANE_TOKEN[lane.status], LANE_LABEL[lane.status]),
      lane.attempt > 1 ? h("span", { class: "vendor", title: tr("resumed") }, "#" + lane.attempt) : null,
      h("span", { class: "time", "data-start": lane.ended_at || d.as_of ? null : start }, dur(end - start)),
      showTask && lane.task ? h("span", { class: "task" }, lane.task) : null),
    laneMeta(lane),
    live ? h("div", { class: "scan", "aria-hidden": "true" }) : null,
    lane.activities.length ? feed : h("div", { class: "muted" }, lane.from_run_json ? tr("fromRunJson") : live ? tr("waitingFirst") : tr("noActivity")),
    lane.activity_total > lane.activities.length ? h("div", { class: "muted" }, tr("moreActions", { n: lane.activity_total - lane.activities.length })) : null);
}

// ---------- motion, theme, replay ----------
function isDark() { return document.documentElement.getAttribute("data-theme") === "dark"; }
function toggleTheme() {
  const next = isDark() ? "light" : "dark";
  document.documentElement.setAttribute("data-theme", next);
  try { localStorage.setItem("fenrir-board-theme", next); } catch (e) { /* storage may be unavailable */ }
  render();
}
function toggleMotion() {
  const live = document.documentElement.getAttribute("data-motion") === "live";
  document.documentElement.setAttribute("data-motion", live ? "still" : "live");
  render();
}
function setLang(value) {
  if (!STRINGS[value]) return;
  LANG.value = value;
  try { localStorage.setItem("fenrir-board-lang", LANG.value); } catch (e) { /* storage may be unavailable */ }
  applyLang();
  render();
}
function applyLang() {
  document.documentElement.lang = tr("langTag");
  document.title = tr("title");
  document.querySelector(".rail").setAttribute("aria-label", tr("runs"));
  document.getElementById("sheet").setAttribute("aria-label", tr("file"));
}
`;

const INIT = String.raw`
const stored = (() => { try { return localStorage.getItem("fenrir-board-theme"); } catch (e) { return null; } })();
document.documentElement.setAttribute("data-theme", stored || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"));
document.documentElement.setAttribute("data-motion", matchMedia("(prefers-reduced-motion: reduce)").matches ? "still" : "live");
document.addEventListener("visibilitychange", () => document.documentElement.toggleAttribute("data-hidden", document.hidden));
setInterval(() => { for (const el of document.querySelectorAll("[data-start]")) el.textContent = dur(Date.now() - Number(el.getAttribute("data-start"))); }, 1000);
(() => {
  const hash = location.hash;
  if (hash === "#unfiled") { ui.view = "loose"; return; }
  const spec = /^#spec=([1-9]\d{0,9})$/.exec(hash);
  if (spec) { ui.view = "spec"; ui.spec = Number(spec[1]); return; }
  if (!hash.startsWith("#run=")) return;
  let id = null;
  try { id = decodeURIComponent(hash.slice(5)); } catch (e) { return; }
  // Same rule as run ids on the server; anything else would get the stream refused.
  if (/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(id)) ui.run = id;
})();
applyLang();
connect();
`;

const PAGE = String.raw`<!doctype html>
<html lang="en" data-motion="live">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>fenrir board</title>
<link rel="icon" href="${faviconHref()}">
<style>${STYLE}${FLOW_STYLE}${SPEC_STYLE}</style>
</head>
<body>
<div class="app">
  <nav class="rail" aria-label="Runs">
    <div class="panel brand">${markInline("logo")}<b>fenrir</b><span class="project" id="project"></span></div>
    <div class="panel runs" id="runs"></div>
    <div class="panel conn" id="conn" role="status"></div>
  </nav>
  <main class="main" id="main"></main>
</div>
<div class="sheet-wrap" id="sheet" role="dialog" aria-modal="true" aria-label="File"></div>
<script>const STRINGS = ${JSON.stringify(BOARD_STRINGS).replaceAll("<", "\\u003c")};
${SCRIPT}${FLOW_SCRIPT}${SPEC_SCRIPT}${INIT}</script>
</body>
</html>
`;

/** The board page as served at `/`. */
export function renderBoardPage(): string {
  return PAGE;
}
