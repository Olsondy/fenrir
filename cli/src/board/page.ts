// The board page: one self-contained HTML document (inline CSS and script, no
// network requests other than this server's own API). Everything rendered from
// run data goes through DOM APIs and textContent; see cli/test/board-page.test.ts.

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
  --idle-fill: #f2f2f2; --idle: #c7c7c7; --edge: #d4d4d4; --shadow: 0 1px 2px rgba(0, 0, 0, 0.04);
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
  --idle-fill: #1a1a1a; --idle: #444444; --edge: #333333; --shadow: none;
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
.brand .logo { width: 10px; height: 10px; border-radius: 50%; background: var(--accent); }
.brand b { font-size: 16px; }
.brand .project { margin-left: auto; font-size: 11px; color: var(--text-3); }
.runs { flex: 1; overflow: auto; padding: 8px; display: flex; flex-direction: column; gap: 6px; }
.label { margin: 0; font: 600 11px var(--sans); letter-spacing: .06em; text-transform: uppercase; color: var(--text-3); }
.runs .label { margin: 6px 8px 4px; }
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
.flow-head { display: flex; align-items: flex-start; gap: 10px; padding: 14px 18px 0; }
.flow-head .label { padding-top: 8px; }
.canvas { overflow: auto; padding: 8px 0 0; }
.canvas svg { display: block; }
.lane-box { fill: var(--lane-fill); stroke: var(--lane-line); stroke-dasharray: 5 5; }
.lane-label { font: 600 12px var(--sans); fill: var(--text-2); }
.lane-label .n { fill: var(--text-3); }
.edge { fill: none; stroke: var(--edge); stroke-width: 1.5; }
.edge.future { stroke-dasharray: 4 5; opacity: .7; }
.edge.live { stroke: var(--accent); stroke-width: 2; stroke-dasharray: 7 7; }
html[data-motion="live"] .edge.live { animation: flow .9s linear infinite; }
@keyframes flow { to { stroke-dashoffset: -14; } }
.node { cursor: pointer; }
.node .box { fill: var(--f); stroke: var(--c); stroke-width: 1.2; }
.node.planned .box, .node.ready .box, .node.dropped .box { fill: var(--panel); }
.node.planned .box { stroke-dasharray: 5 4; }
.node .title { font: 600 13px var(--sans); fill: var(--text); }
.node .sub { font: 11px var(--mono); fill: var(--text-2); }
.node.done .title, .node.dropped .title { fill: var(--text-2); }
.node.sel .box { stroke-width: 2.6; }
.node .ring { fill: none; stroke: var(--c); stroke-width: 2; opacity: 0; }
html[data-motion="live"] .node.waiting-user .ring, html[data-motion="live"] .node.running .ring { animation: breathe 2.2s ease-in-out infinite; }
@keyframes breathe { 0%, 100% { opacity: 0; } 50% { opacity: .55; } }
.node:focus-visible .box { stroke-width: 3; }
.card { margin-left: auto; width: min(380px, 50%); padding: 10px 14px; background: var(--panel); border: 1px solid var(--line); border-radius: 8px; }
.card h3 { margin: 0 0 8px; font-size: 12px; color: var(--text-2); font-weight: 500; }
.card ol { margin: 0; padding: 0; list-style: none; display: grid; gap: 6px; }
.card li { display: grid; grid-template-columns: auto 1fr; gap: 8px; font-size: 12.5px; }
.card .id { font: 700 12px var(--mono); color: var(--run); white-space: nowrap; }
.card .txt { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.caption { margin: 10px 18px 16px; padding: 11px 16px; border-radius: 8px; border: 1px solid var(--line); text-align: center; font-size: 14px; min-height: 46px; display: flex; align-items: center; justify-content: center; gap: 10px; }
.caption .step { font: 700 12px var(--sans); color: var(--accent); padding: 2px 8px; border-radius: 999px; background: var(--accent-soft); white-space: nowrap; }
.caption .what { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
html[data-motion="live"] .caption .what { animation: rise .35s ease-out; }
@keyframes rise { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: none; } }
.replay { display: flex; align-items: center; gap: 10px; margin: 0 18px 14px; font: 11.5px var(--mono); color: var(--text-2); }
.replay input { flex: 1; accent-color: var(--accent); }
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
  if (stored === "en" || stored === "zh") return { value: stored };
  return { value: (navigator.languages && navigator.languages[0] || navigator.language || "en").toLowerCase().startsWith("zh") ? "zh" : "en" };
})();
/** UI text in the current language; {name} placeholders take vars. */
function tr(key, vars) {
  let text = (STRINGS[LANG.value] && STRINGS[LANG.value][key]) || STRINGS.en[key] || key;
  for (const [k, v] of Object.entries(vars || {})) text = text.split("{" + k + "}").join(String(v));
  return text;
}
const labels = (prefix) => new Proxy({}, { get: (_, key) => tr(prefix + "." + String(key)) });
const PHASE_LABEL = labels("phase"), TASK_LABEL = labels("task"), RUN_LABEL = labels("run"), LANE_LABEL = labels("lane"), VERB = labels("verb"), KIND_LABEL = labels("kind"), STATE_LABEL = labels("state");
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
function runStatusKey(status) { return status === "active" ? "running" : status; }

// ---------- data: live stream, replay and files ----------
const ui = { overview: null, run: null, detail: null, task: null, online: false, replay: null, playing: null, playTimer: null, seekSeq: 0, source: null };
function connect() {
  if (ui.source) ui.source.close();
  const source = new EventSource("/api/events" + (ui.run ? "?run=" + encodeURIComponent(ui.run) : ""));
  ui.source = source;
  source.addEventListener("open", () => { ui.online = true; renderConn(); });
  source.addEventListener("error", () => { ui.online = false; renderConn(); });
  source.addEventListener("overview", (e) => {
    ui.overview = JSON.parse(e.data);
    const ids = ui.overview.runs.map((r) => r.id);
    if (ids.length && !ids.includes(ui.run)) { selectRun(ids.includes(ui.overview.current_run) ? ui.overview.current_run : ids[0]); return; }
    if (!ids.length && ui.replay) stopReplay();
    // During replay only the run list changes; the replayed view stays as it is.
    if (ui.replay) renderRail(); else render();
  });
  source.addEventListener("run", (e) => {
    const detail = JSON.parse(e.data);
    if (detail.summary.id !== ui.run) return;
    ui.detail = detail;
    if (!ui.replay) render();
  });
}
function selectRun(id) {
  ui.run = id; ui.detail = null; ui.task = null; stopReplay();
  history.replaceState(null, "", "#run=" + encodeURIComponent(id));
  connect();
  render();
}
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
function render() {
  renderRail();
  renderConn();
  const main = document.getElementById("main");
  const d = ui.replay ? ui.replay.detail : ui.detail;
  if (!ui.overview) { put(main); return; }
  if (!ui.overview.runs.length) {
    put(main, h("div", { class: "panel empty" }, h("div", {}, h("p", {}, tr("noRuns")), h("code", {}, "fenrir mark --run <id> plan"))));
    return;
  }
  if (!d) { put(main, h("div", { class: "panel empty" }, h("p", {}, tr("loading")))); return; }
  if (ui.task && !d.tasks.some((t) => t.id === ui.task)) ui.task = null;
  put(main, renderTop(d), d.tasks.length || d.event_count || ui.replay ? renderFlow(d) : null, renderLower(d));
}
function renderRail() {
  document.getElementById("project").textContent = ui.overview ? ui.overview.project : "";
  const box = document.getElementById("runs");
  const runs = ui.overview ? ui.overview.runs : [];
  put(box, h("h2", { class: "label" }, tr("runs")), ...runs.map((r) => {
    const st = runStatusKey(r.status), c = r.counts;
    const pct = c.total ? Math.round(c.done / c.total * 100) : r.status === "done" ? 100 : 0;
    return h("button", { class: "run-item", "aria-current": r.id === ui.run ? "true" : "false", onclick: () => selectRun(r.id) },
      h("div", { class: "row" }, h("span", { class: "name", title: r.id }, r.id), h("span", { class: "tok bare s-" + st, title: RUN_LABEL[r.status] }, icon(st, RUN_LABEL[r.status]))),
      h("div", { class: "meter", role: "img", "aria-label": tr("tasksDoneAria", { done: c.done, total: c.total }) }, h("i", { style: "width:" + pct + "%" })),
      h("div", { class: "meta" }, h("span", {}, r.phase ? PHASE_LABEL[r.phase] : "—"), h("span", {}, c.total ? c.done + "/" + c.total : tr("agentsCount", { n: r.lanes }))));
  }));
}
function renderConn() {
  put(document.getElementById("conn"), h("span", { class: "pulse" + (ui.online ? "" : " off") }), ui.online ? tr("live") : tr("reconnecting"));
}
function renderTop(d) {
  const sum = d.summary, idx = sum.phase ? PHASES.indexOf(sum.phase) : -1, c = sum.counts;
  const pct = c.total ? Math.round(c.done / c.total * 100) : 0;
  const live = document.documentElement.getAttribute("data-motion") === "live";
  return h("header", { class: "panel top" },
    h("div", { class: "top-row" }, h("h1", {}, sum.id), tok(runStatusKey(sum.status), RUN_LABEL[sum.status]),
      c.total ? h("span", { class: "progress" }, h("span", {}, c.done + " / " + c.total), h("span", { class: "meter" }, h("i", { style: "width:" + pct + "%" }))) : null,
      h("div", { class: "tools" },
        h("button", { class: "tool", "aria-pressed": live ? "true" : "false", title: tr("motionTitle"), onclick: toggleMotion }, icon("wave"), live ? tr("motionLive") : tr("motionStill")),
        h("button", { class: "tool", title: tr("themeTitle"), onclick: toggleTheme }, icon("sun"), isDark() ? tr("dark") : tr("light")),
        h("button", { class: "tool", title: tr("langTitle"), lang: LANG.value === "zh" ? "en" : "zh", onclick: toggleLang }, tr("langSwitch")))),
    d.phases.length ? h("ol", { class: "phases", "aria-label": tr("phaseAria") }, PHASES.map((p, i) => {
      const mark = d.phases.filter((m) => m.phase === p).at(-1);
      return h("li", { class: i < idx ? "past" : i === idx ? "now" : "", "aria-current": i === idx ? "step" : null, title: mark ? clock(mark.at) + (mark.note ? " · " + mark.note : "") : null },
        h("span", { class: "n" }, String(i + 1).padStart(2, "0")), PHASE_LABEL[p]);
    })) : null,
    sum.waiting.length ? h("div", { class: "ask", role: "status" }, tok("waiting-user", TASK_LABEL["waiting-user"]),
      sum.waiting.map((t) => h("button", { onclick: () => { ui.task = t.id; render(); } }, t.title))) : null,
    sum.warnings.map((w) => h("div", { class: "warn", role: "status" }, h("span", { class: "tok bare s-rework" }, icon("rework")), w)));
}
function owners(tasks) {
  const seen = [];
  for (const o of ["user", "host"]) if (tasks.some((t) => t.owner === o)) seen.push(o);
  for (const t of tasks.slice().sort((a, b) => a.updated_at.localeCompare(b.updated_at))) if (!seen.includes(t.owner)) seen.push(t.owner);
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
function renderFlow(d) {
  return flowPanel(d, d.tasks.length ? renderGraph(d) : h("div", { class: "muted" }, tr("noTasks")));
}
function renderGraph(d) {
  const W = 212, H = 60, CX = 64, RY = 14, PAD = 34, LEFT = 24, TOP = 8;
  const depth = depthOf(d.tasks), laneOwners = owners(d.tasks), cell = new Map();
  for (const t of d.tasks.slice().sort((a, b) => a.updated_at.localeCompare(b.updated_at))) {
    const key = t.owner + "|" + depth.get(t.id);
    cell.set(key, (cell.get(key) || []).concat(t));
  }
  const rows = new Map(laneOwners.map((o) => [o, Math.max(1, ...[...cell.entries()].filter(([k]) => k.startsWith(o + "|")).map(([, v]) => v.length))]));
  const cols = Math.max(...d.tasks.map((t) => depth.get(t.id))) + 1;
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
  const width = LEFT * 2 + 32 + cols * (W + CX) - CX, height = y + 8;
  const svg = s("svg", { width, height, viewBox: "0 0 " + width + " " + height, role: "img", "aria-label": tr("graphAria") },
    s("defs", {},
      s("marker", { id: "arrow", viewBox: "0 0 10 10", refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: "auto-start-reverse" }, s("path", { d: "M0,1 L9,5 L0,9 z", fill: "var(--edge)" })),
      s("marker", { id: "arrow-live", viewBox: "0 0 10 10", refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: "auto-start-reverse" }, s("path", { d: "M0,1 L9,5 L0,9 z", fill: "var(--accent)" }))));
  const labels = s("g", {});
  laneOwners.forEach((o, i) => {
    const ly = laneY.get(o);
    svg.append(s("rect", { class: "lane-box", x: LEFT, y: ly, width: width - LEFT * 2, height: PAD + rows.get(o) * (H + RY) - 4, rx: 10 }));
    labels.append(s("text", { class: "lane-label", x: LEFT + 16, y: ly + 21 }, s("tspan", { class: "n" }, String(i + 1).padStart(2, "0") + " / "), o));
  });
  const byId = new Map(d.tasks.map((t) => [t.id, t]));
  for (const t of d.tasks) for (const dep of t.after) {
    const a = pos.get(dep), b = pos.get(t.id);
    if (!a || !b) continue;
    const live = ["running", "waiting-user", "checking"].includes(t.status) && byId.get(dep) && byId.get(dep).status === "done";
    const future = t.status === "planned" || t.status === "ready";
    const x1 = a.x + W, y1 = a.y + H / 2, x2 = b.x - 2, y2 = b.y + H / 2, mx = x1 + CX / 2, r = Math.min(10, Math.abs(y2 - y1) / 2), dir = Math.sign(y2 - y1);
    const path = y1 === y2 ? "M" + x1 + "," + y1 + " H" + x2
      : "M" + x1 + "," + y1 + " H" + (mx - r) + " Q" + mx + "," + y1 + " " + mx + "," + (y1 + dir * r) + " V" + (y2 - dir * r) + " Q" + mx + "," + y2 + " " + (mx + r) + "," + y2 + " H" + x2;
    svg.append(s("path", { class: "edge" + (live ? " live" : future ? " future" : ""), d: path, "marker-end": live ? "url(#arrow-live)" : "url(#arrow)" }));
  }
  for (const t of d.tasks) {
    const p = pos.get(t.id);
    const ic = icon(t.status);
    for (const [k, v] of Object.entries({ x: W - 26, y: 10, width: 16, height: 16, style: "color: var(--c)" })) ic.setAttribute(k, String(v));
    svg.append(s("g", { class: "node s-" + t.status + " " + t.status + (t.id === ui.task ? " sel" : ""), transform: "translate(" + p.x + "," + p.y + ")",
      tabindex: 0, role: "button", "aria-label": t.title + ", " + TASK_LABEL[t.status],
      onclick: () => { ui.task = t.id; render(); }, onkeydown: (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); ui.task = t.id; render(); } } },
      s("title", {}, t.title + " · " + TASK_LABEL[t.status]),
      s("rect", { class: "ring", x: -5, y: -5, width: W + 10, height: H + 10, rx: 12 }),
      s("rect", { class: "box", width: W, height: H, rx: 8 }),
      s("text", { class: "title", x: 14, y: 25 }, short(t.title, 21)),
      s("text", { class: "sub", x: 14, y: 44 }, short(t.id, 16)), ic));
  }
  svg.append(labels);
  const canvas = h("div", { class: "canvas" }, svg);
  canvas.addEventListener("scroll", () => labels.setAttribute("transform", "translate(" + canvas.scrollLeft + ",0)"));
  const open = d.tasks.filter((t) => t.status !== "done" && t.status !== "dropped").map((t) => pos.get(t.id).x);
  const focus = () => {
    canvas.scrollLeft = open.length ? Math.max(0, Math.min(...open) - W - CX) : canvas.scrollWidth;
    labels.setAttribute("transform", "translate(" + canvas.scrollLeft + ",0)");
  };
  requestAnimationFrame(focus);
  return canvas;
}
function flowPanel(d, canvas) {
  const cap = caption(d);
  return h("section", { class: "panel", "aria-label": tr("workflow") },
    h("div", { class: "flow-head" }, h("h2", { class: "label" }, tr("workflow")),
      d.event_count ? h("button", { class: "tool", style: "margin-left:8px", "data-play": true, "aria-pressed": ui.playing ? "true" : "false", onclick: togglePlay }, icon(ui.playing ? "pause" : "play"), ui.playing ? tr("pause") : tr("replay")) : null,
      d.decisions.length ? h("aside", { class: "card", "aria-label": tr("decisionsAria") }, h("h3", {}, tr("decisions")),
        h("ol", {}, d.decisions.map((x) => h("li", {}, h("span", { class: "id" }, x.ref), h("span", { class: "txt", title: x.note }, x.note))))) : null),
    canvas,
    ui.replay ? h("div", { class: "replay" }, h("span", {}, d.as_of ? clock(d.as_of) : "–"),
      h("input", { type: "range", min: 0, max: d.event_count, value: ui.replay.until, "aria-label": tr("replayPosition"), oninput: (e) => { if (ui.playing) { pausePlay(); showPaused(); } else ui.seekSeq += 1; e.target.nextElementSibling.textContent = e.target.value + " / " + d.event_count; }, onchange: (e) => seekFromScrubber(Number(e.target.value)) }),
      h("span", {}, ui.replay.until + " / " + d.event_count), h("button", { class: "tool", onclick: () => { stopReplay(); render(); } }, tr("backToLive"))) : null,
    h("div", { class: "caption", "aria-live": "polite" }, cap.step ? h("span", { class: "step" }, cap.step) : null, h("span", { class: "what" }, cap.text)));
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
function toggleLang() {
  LANG.value = LANG.value === "zh" ? "en" : "zh";
  try { localStorage.setItem("fenrir-board-lang", LANG.value); } catch (e) { /* storage may be unavailable */ }
  applyLang();
  render();
}
function applyLang() {
  document.documentElement.lang = LANG.value === "zh" ? "zh-CN" : "en";
  document.title = tr("title");
  document.querySelector(".rail").setAttribute("aria-label", tr("runs"));
  document.getElementById("sheet").setAttribute("aria-label", tr("file"));
}
function pausePlay() {
  if (ui.playTimer) clearTimeout(ui.playTimer);
  ui.playTimer = null;
  ui.playing = null;
  // An answer still in flight belongs to the playback that was just paused.
  ui.seekSeq += 1;
}
/** Shows the replay button as paused without rebuilding the view (used while the scrubber is dragged). */
function showPaused() {
  const button = document.querySelector("[data-play]");
  if (!button) return;
  button.setAttribute("aria-pressed", "false");
  put(button, icon("play"), tr("replay"));
}
function seekFromScrubber(until) {
  const seq = ui.seekSeq + 1, run = ui.run;
  seek(until).catch(() => {
    // Only the latest request for this run may end the replay.
    if (seq === ui.seekSeq && run === ui.run) { stopReplay(); render(); }
  });
}
function stopReplay() { pausePlay(); ui.seekSeq += 1; ui.replay = null; }
/** Shows the run as of event until; an answer overtaken by a newer request, a run switch or leaving replay is dropped. */
async function seek(until) {
  const seq = ++ui.seekSeq, run = ui.run;
  const detail = await loadAt(until);
  if (seq !== ui.seekSeq || run !== ui.run) return false;
  ui.replay = { until, detail };
  render();
  return true;
}
async function togglePlay() {
  if (ui.playing) { pausePlay(); render(); return; }
  const total = (ui.replay ? ui.replay.detail : ui.detail).event_count;
  let until = ui.replay && ui.replay.until < total ? ui.replay.until : 0;
  const token = {};
  ui.playing = token;
  const step = async () => {
    until += 1;
    let shown = false;
    try { shown = await seek(until); } catch (err) { if (ui.playing === token) { stopReplay(); render(); } return; }
    if (ui.playing !== token || !shown) return;
    if (until < total) ui.playTimer = setTimeout(step, 260);
    else { ui.playing = null; render(); }
  };
  ui.playTimer = setTimeout(step, 0);
  render();
}
const stored = (() => { try { return localStorage.getItem("fenrir-board-theme"); } catch (e) { return null; } })();
document.documentElement.setAttribute("data-theme", stored || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"));
document.documentElement.setAttribute("data-motion", matchMedia("(prefers-reduced-motion: reduce)").matches ? "still" : "live");
document.addEventListener("visibilitychange", () => document.documentElement.toggleAttribute("data-hidden", document.hidden));
setInterval(() => { for (const el of document.querySelectorAll("[data-start]")) el.textContent = dur(Date.now() - Number(el.getAttribute("data-start"))); }, 1000);
const initial = (() => {
  if (!location.hash.startsWith("#run=")) return null;
  let id = null;
  try { id = decodeURIComponent(location.hash.slice(5)); } catch (e) { return null; }
  // Same rule as run ids on the server; anything else would get the stream refused.
  return /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(id) ? id : null;
})();
if (initial) ui.run = initial;
applyLang();
connect();
`;

const PAGE = String.raw`<!doctype html>
<html lang="en" data-motion="live">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>fenrir board</title>
<style>${STYLE}</style>
</head>
<body>
<div class="app">
  <nav class="rail" aria-label="Runs">
    <div class="panel brand"><span class="logo" aria-hidden="true"></span><b>fenrir</b><span class="project" id="project"></span></div>
    <div class="panel runs" id="runs"></div>
    <div class="panel conn" id="conn" role="status"></div>
  </nav>
  <main class="main" id="main"></main>
</div>
<div class="sheet-wrap" id="sheet" role="dialog" aria-modal="true" aria-label="File"></div>
<script>const STRINGS = ${JSON.stringify(BOARD_STRINGS).replaceAll("<", "\\u003c")};
${SCRIPT}</script>
</body>
</html>
`;

/** The board page as served at `/`. */
export function renderBoardPage(): string {
  return PAGE;
}
