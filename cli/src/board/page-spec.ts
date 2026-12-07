// The GitHub side of the board page: specs in the rail, the spec view, unfiled
// issues and the waiting state for a named run or spec that does not exist yet.
// Inlined into the page by page.ts; the same rules apply (DOM APIs and
// textContent only, no URL literals, see cli/test/board-page.test.ts).

export const SPEC_STYLE = String.raw`
.sec { display: flex; align-items: center; justify-content: space-between; margin: 10px 8px 4px; }
.sec .label { margin: 0; }
.sec .count { font: 11px var(--mono); color: var(--text-3); }
.run-item .num { font: 11px var(--mono); color: var(--text-3); margin-right: 6px; }
.tracker { display: flex; align-items: center; gap: 8px; margin: 8px 8px 2px; padding: 8px 10px; border-radius: 8px; font-size: 12px; color: var(--text-2); }
.tracker svg { width: 14px; height: 14px; flex: none; }
.tracker.off { border: 1px dashed var(--line); }
.tracker.off svg { color: var(--wait); }
.counts { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 14px; }
a.tool { text-decoration: none; color: inherit; }
.top-row.spec-row { flex-wrap: nowrap; }
.top-row.spec-row > :not(h1) { flex: none; }
.top h1.spec-title { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.lang { border: 1px solid var(--line); background: var(--panel); color: var(--text); border-radius: 8px; padding: 5px 8px; font-size: 12px; }
.chip { display: inline-block; font: 11.5px var(--mono); padding: 1px 7px; border-radius: 6px; border: 1px solid var(--line); margin: 0 4px 4px 0; color: var(--text-2); }
.blist { display: flex; flex-direction: column; gap: 4px; }
.blist button { display: flex; align-items: center; gap: 8px; width: 100%; min-width: 0; border: 1px solid var(--line); background: var(--panel); border-radius: 6px; padding: 4px 8px; cursor: pointer; text-align: left; font-size: 12.5px; }
.blist button:disabled { cursor: default; }
.blist .n { font: 11.5px var(--mono); color: var(--text-3); white-space: nowrap; }
.blist .t { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.timeline { list-style: none; margin: 0; padding: 4px 16px 12px; display: grid; gap: 6px; }
.timeline li { display: grid; grid-template-columns: 78px 1fr auto; gap: 8px; font-size: 12.5px; align-items: center; }
.timeline .at { font: 11px var(--mono); color: var(--text-3); }
.timeline .who { font: 11.5px var(--mono); color: var(--text-2); }
.node .bar-bg { fill: var(--idle-fill); }
.node .bar { fill: var(--done); }
.waiting { display: grid; place-items: center; min-height: 50vh; text-align: center; color: var(--text-2); }
.waiting svg { width: 22px; height: 22px; color: var(--run); }
.loose-row { display: grid; grid-template-columns: 70px minmax(0, 1fr) auto 90px; gap: 12px; align-items: center; padding: 10px 18px; border-top: 1px solid var(--line); color: inherit; text-decoration: none; }
.loose-row:hover { background: var(--accent-soft); }
.loose-row .n, .loose-row .c { font: 11.5px var(--mono); color: var(--text-3); }
`;

export const SPEC_SCRIPT = String.raw`
// ---------- GitHub specs ----------
/** Issue links are followed only to github.com (the server keeps nothing else either). */
const GITHUB = "https:" + "//github.com/";
const TRACKER_LABEL = labels("tracker"), FIX_LABEL = labels("fix"), MARKER_LABEL = labels("marker");
/** MM-DD HH:MM in local time, for records that span days. */
function stamp(iso) {
  const d = new Date(iso), two = (n) => String(n).padStart(2, "0");
  return two(d.getMonth() + 1) + "-" + two(d.getDate()) + " " + two(d.getHours()) + ":" + two(d.getMinutes());
}
function githubUrl(url) { return typeof url === "string" && url.startsWith(GITHUB) ? url : null; }
function githubLink(url, text, label) {
  const href = githubUrl(url);
  return href ? h("a", { class: "tool", href, target: "_blank", rel: "noopener noreferrer", "aria-label": label, title: label }, icon("ext"), text) : null;
}
/** An idle open spec says what its tickets can do: start (ready) or wait on blockers (planned). */
function specStatusKey(sp) {
  if (sp.state === "closed") return "done";
  if (sp.status === "idle") return sp.counts.ready ? "ready" : sp.counts.planned ? "planned" : "idle";
  return runStatusKey(sp.status);
}
function specStatusLabel(sp) {
  const key = specStatusKey(sp);
  return key === "done" || key === "ready" || key === "planned" ? TASK_LABEL[key] : RUN_LABEL[sp.status];
}
/** Lane name for a ticket lane key; the empty key is named by how the spec\'s lanes are split. */
function ticketLaneName(d, key) {
  if (key) return d.lane_labels[key] || key;
  return d.lanes_by === "role" ? tr("lane.noRole") : d.lanes_by === "assignee" ? tr("lane.unassigned") : "#" + d.spec.number + " · " + tr("lane.direct");
}
/** Lane order for tickets: the spec\'s own lane first when split by group, the unnamed lane last otherwise. */
function ticketLanes(d, tasks) {
  const keys = [...new Set(tasks.map((t) => t.owner))];
  const rank = (k) => (k === "" ? (d.lanes_by === "group" ? 0 : 2) : 1);
  return keys.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b, undefined, { numeric: true }));
}
function specRail() {
  const o = ui.overview, t = o.tracker, items = [];
  const on = t.state === "ok" || ((t.state === "error" || t.state === "loading") && (o.specs.length > 0 || o.loose.length > 0));
  if (!on) {
    const reason = TRACKER_LABEL[t.state];
    const fix = t.state === "loading" ? null : t.state === "error" && t.error ? message(t.error) + ". " + FIX_LABEL.error : FIX_LABEL[t.state];
    items.push(h("div", { class: "tracker" + (t.state === "loading" ? "" : " off"), tabindex: 0, title: fix, "aria-label": fix ? reason + ". " + fix : reason }, icon(t.state === "loading" ? "clock" : "warn"), reason));
    return items;
  }
  const item = (sp) => {
    const st = specStatusKey(sp), pct = sp.progress.total ? Math.round(sp.progress.done / sp.progress.total * 100) : 0;
    const open = Object.entries(sp.counts).filter(([k, n]) => n > 0 && ["waiting_user", "running", "rework", "checking", "failed", "ready", "planned"].includes(k));
    return h("button", { class: "run-item", "aria-current": ui.view === "spec" && ui.spec === sp.number ? "true" : "false", onclick: () => selectSpec(sp.number) },
      h("div", { class: "row" }, h("span", { class: "name", title: sp.title }, h("span", { class: "num" }, "#" + sp.number), sp.title), h("span", { class: "tok bare s-" + st }, icon(st, specStatusLabel(sp)))),
      h("div", { class: "meter", role: "img", "aria-label": tr("tasksDoneAria", { done: sp.progress.done, total: sp.progress.total }) }, h("i", { style: "width:" + pct + "%" })),
      h("div", { class: "meta" }, h("span", {}, sp.state === "closed" ? TASK_LABEL.done : open.slice(0, 2).map(([k, n]) => TASK_LABEL[k.replace("_", "-")] + " " + n).join(" · ") || TASK_LABEL.done), h("span", {}, sp.progress.done + "/" + sp.progress.total)));
  };
  o.specs.filter((sp) => sp.state === "open").forEach((sp) => items.push(item(sp)));
  if (o.loose.length) {
    items.push(h("button", { class: "run-item", "aria-current": ui.view === "loose" ? "true" : "false", onclick: selectLoose },
      h("div", { class: "row" }, h("span", { class: "name" }, tr("unfiled")), h("span", { class: "tok bare s-ready" }, icon("inbox"))),
      h("div", { class: "meta" }, h("span", {}, tr("looseHint")), h("span", {}, String(o.loose.length)))));
  }
  const closed = o.specs.filter((sp) => sp.state === "closed");
  if (closed.length) {
    items.push(h("div", { class: "sec" }, h("h2", { class: "label" }, tr("closedSpecs"))));
    closed.forEach((sp) => items.push(item(sp)));
  }
  const synced = t.synced_at ? tr("tracker.synced", { repo: t.repo, when: ago(t.synced_at, Date.now()) }) : t.repo;
  const problem = t.error ? message(t.error) : TRACKER_LABEL.error;
  items.push(t.state === "error"
    ? h("div", { class: "tracker off", tabindex: 0, title: problem, "aria-label": problem }, icon("warn"), synced)
    : h("div", { class: "tracker", title: synced }, icon("gh"), synced));
  return items;
}

// ---------- views ----------
function topTools(...lead) {
  const live = document.documentElement.getAttribute("data-motion") === "live";
  return h("div", { class: "tools" }, lead,
    h("button", { class: "tool", "aria-pressed": live ? "true" : "false", title: tr("motionTitle"), onclick: toggleMotion }, icon("wave"), live ? tr("motionLive") : tr("motionStill")),
    h("button", { class: "tool", title: tr("themeTitle"), onclick: toggleTheme }, icon("sun"), isDark() ? tr("dark") : tr("light")),
    h("select", { class: "lang", "aria-label": tr("language"), onchange: (e) => setLang(e.target.value) },
      Object.keys(STRINGS).map((k) => h("option", { value: k, selected: k === LANG.value }, STRINGS[k].langName))));
}
function renderWaiting(main) {
  const what = ui.view === "spec" ? tr("waitingSpec", { n: ui.spec }) : tr("waitingRun", { id: ui.run });
  const t = ui.overview.tracker, blocked = ui.view === "spec" && !["ok", "loading", "error"].includes(t.state);
  put(main, h("header", { class: "panel top" }, h("div", { class: "top-row" }, h("h1", {}, ui.view === "spec" ? "#" + ui.spec : ui.run), topTools())),
    h("div", { class: "panel waiting", role: "status" }, h("div", {}, icon("clock"), h("p", {}, what), h("p", { class: "muted" }, blocked ? FIX_LABEL[t.state] : tr("waitingSub")))));
}
function renderLoose(main) {
  const o = ui.overview;
  put(main, h("header", { class: "panel top" }, h("div", { class: "top-row" }, h("h1", {}, tr("looseTitle")), topTools())),
    h("section", { class: "panel tasks", "aria-label": tr("looseTitle") }, h("h2", { class: "label" }, tr("looseHint")),
      o.loose.map((i) => h(githubUrl(i.url) ? "a" : "div", { class: "loose-row", href: githubUrl(i.url), target: "_blank", rel: "noopener noreferrer" },
        h("span", { class: "n" }, "#" + i.number), h("b", {}, i.title), h("span", {}, i.labels.map((l) => h("span", { class: "chip" }, l))), h("span", { class: "c" }, ago(i.updated_at, Date.now()))))));
}
function renderSpecView(main, arm) {
  const d = ui.specDetail;
  if (!d || d.spec.number !== ui.spec) { put(main, h("div", { class: "panel empty" }, h("p", {}, tr("loading")))); return; }
  if (ui.task && !d.tasks.some((t) => t.id === ui.task)) ui.task = null;
  const big = d.tasks.length > 12;
  if (ui.showDone === null) ui.showDone = !big;
  const shown = ui.showDone ? d.tasks : d.tasks.filter((t) => t.status !== "done" && t.status !== "dropped");
  const view = { ...d, tasks: shown };
  const flow = h("section", { class: "panel", "aria-label": tr("tickets") },
    h("div", { class: "flow-head" }, h("h2", { class: "label" }, tr("tickets")),
      h("button", { class: "tool", style: "margin-left:8px", "aria-pressed": ui.showDone ? "true" : "false", onclick: () => { ui.showDone = !ui.showDone; render(); } }, icon("done"), tr("showDone"))),
    shown.length ? renderGraph(view, arm) : h("div", { class: "muted" }, tr("allTicketsDone")));
  put(main, specTop(d), flow, h("div", { class: "lower" }, ticketList(d), ticketSide(d)));
}
function specTop(d) {
  const sp = d.spec, st = specStatusKey(sp), pct = sp.progress.total ? Math.round(sp.progress.done / sp.progress.total * 100) : 0;
  const order = ["waiting_user", "running", "rework", "checking", "failed", "ready", "planned", "done", "dropped"];
  return h("header", { class: "panel top" },
    h("div", { class: "top-row spec-row" }, h("h1", { class: "spec-title", title: sp.title }, sp.title), tok(st, specStatusLabel(sp)),
      h("span", { class: "progress" }, h("span", {}, sp.progress.done + " / " + sp.progress.total), h("span", { class: "meter" }, h("i", { style: "width:" + pct + "%" }))),
      topTools(githubLink(sp.url, "#" + sp.number, tr("openOnGitHub")))),
    h("div", { class: "counts" }, order.filter((k) => sp.counts[k]).map((k) => tok(k.replace("_", "-"), TASK_LABEL[k.replace("_", "-")] + " " + sp.counts[k]))),
    sp.waiting.length ? h("div", { class: "ask", role: "status" }, tok("waiting-user", TASK_LABEL["waiting-user"]),
      sp.waiting.map((w) => h("button", { onclick: () => { ui.task = w.id; render(); } }, w.title))) : null);
}
function ticketList(d) {
  return h("section", { class: "panel tasks", "aria-label": tr("tickets") }, h("h2", { class: "label" }, tr("tickets")),
    d.tasks.map((t) => {
      const k = t.ticket;
      return h("div", { class: "task-row" + (t.status === "done" || t.status === "dropped" ? " closed" : ""), role: "button", tabindex: 0,
        "aria-selected": t.id === ui.task ? "true" : "false", onclick: () => { ui.task = t.id; render(); }, onkeydown: (e) => { if (e.key === "Enter") { ui.task = t.id; render(); } } },
        h("span", {}, tok(t.status, TASK_LABEL[t.status])),
        h("span", { class: "t" }, h("b", { title: t.title }, t.title), h("span", {}, t.id + (t.after.length ? "  ← " + t.after.join(", ") : ""))),
        h("span", { class: "c", title: ticketLaneName(d, t.owner) }, d.lanes_by === "group" && t.owner ? t.owner : ticketLaneName(d, t.owner)),
        h("span", { class: "c" }, k && k.children ? k.children.done + "/" + k.children.total : k && k.extra_labels.length ? k.extra_labels.join(", ") : "—"),
        h("span", { class: "c", title: new Date(t.updated_at).toLocaleString() }, ago(t.updated_at, Date.now())));
    }));
}
function ticketButtons(d, ids) {
  const byId = new Map(d.tasks.map((t) => [t.id, t]));
  return h("div", { class: "blist" }, ids.map((b) => {
    const t = byId.get(b.id);
    if (!t) return h("button", { disabled: true, title: b.open ? tr("outsideOpen") : tr("outsideClosed") }, tok(b.open ? "idle" : "done", ""), h("span", { class: "n" }, b.id), h("span", { class: "t" }, tr("outsideSpec")));
    return h("button", { onclick: () => { ui.task = t.id; render(); } }, tok(t.status, ""), h("span", { class: "n" }, t.id), h("span", { class: "t" }, t.title));
  }));
}
function ticketSide(d) {
  const t = d.tasks.find((x) => x.id === ui.task), k = t && t.ticket;
  if (!t || !k) return h("aside", { class: "panel side", "aria-label": tr("ticket") }, h("div", { class: "side-head" }, h("h2", {}, tr("ticket"))), h("div", { class: "muted" }, tr("selectTicket")));
  const blocks = d.tasks.filter((x) => x.after.includes(t.id)).map((x) => ({ id: x.id, open: true }));
  const body = h("div", { class: "side-body" }, h("dl", { class: "facts" },
    h("dt", {}, tr("fact.status")), h("dd", {}, tok(t.status, TASK_LABEL[t.status])),
    t.verdict ? [h("dt", {}, tr("fact.verdict")), h("dd", {}, tok(t.verdict === "passed" ? "done" : "rework", VERDICT_LABEL[t.verdict]))] : null,
    k.cycle ? [h("dt", {}, tr("fact.cycle")), h("dd", { class: "mono" }, String(k.cycle))] : null,
    k.labels.length ? [h("dt", {}, tr("fact.labels")), h("dd", {}, k.labels.map((l) => h("span", { class: "chip" }, l)))] : null,
    h("dt", {}, tr("fact.assignees")), h("dd", { class: "mono" }, k.assignees.join(", ") || "—"),
    k.group ? [h("dt", {}, tr("fact.group")), h("dd", {}, ticketButtons(d, [{ id: k.group, open: true }]))] : null,
    k.children ? [h("dt", {}, tr("fact.children")), h("dd", { class: "mono" }, k.children.done + " / " + k.children.total)] : null,
    k.blocked_by.length ? [h("dt", {}, tr("fact.blockedBy")), h("dd", {}, ticketButtons(d, k.blocked_by))] : null,
    blocks.length ? [h("dt", {}, tr("fact.blocks")), h("dd", {}, ticketButtons(d, blocks))] : null,
    k.prs.length ? [h("dt", {}, tr("fact.prs")), h("dd", { class: "mono" }, k.prs.map((p) => "#" + p.number + " " + p.state).join(", "))] : null));
  if (k.markers.length) {
    body.append(h("h3", { class: "label", style: "padding: 8px 16px 4px" }, tr("timeline")), h("ol", { class: "timeline" }, k.markers.map((m) =>
      h("li", {}, h("span", { class: "at", title: new Date(m.at).toLocaleString() }, stamp(m.at)), h("span", {}, MARKER_LABEL[m.kind] + (m.cycle ? " · " + m.cycle : ""), " ", h("span", { class: "who" }, m.agent || m.role || "")),
        m.verdict ? tok(m.verdict === "passed" ? "done" : "rework", VERDICT_LABEL[m.verdict]) : h("span", { class: "who" }, m.commit || m.stage || "")))));
  }
  return h("aside", { class: "panel side", "aria-label": tr("ticket") },
    h("div", { class: "side-head" }, h("h2", {}, t.title), githubLink(k.url, t.id, tr("openOnGitHub")), h("button", { class: "x", "aria-label": tr("closeTask"), onclick: () => { ui.task = null; render(); } }, "×")),
    body);
}
`;
