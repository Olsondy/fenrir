// ---- Language and copy buttons. The script in the page's head has already chosen the language.
const root = document.documentElement;
const T = (en, zh) => `<span class="l-en">${en}</span><span class="l-zh">${zh}</span>`;
const CALM = matchMedia("(prefers-reduced-motion: reduce)").matches;
document.addEventListener("click", (e) => {
  if (e.target.closest("[data-lang-toggle]")) {
    const next = root.lang === "en" ? "zh" : "en";
    root.lang = next === "zh" ? "zh-CN" : "en";
    try { localStorage.setItem("fenrir-lang", next); } catch { /* the address keeps the choice */ }
    history.replaceState(null, "", `?lang=${next}${location.hash}`);
  }
  const copy = e.target.closest("[data-copy]");
  if (copy) {
    navigator.clipboard.writeText(copy.dataset.copy).then(
      () => { copy.classList.add("copied"); setTimeout(() => copy.classList.remove("copied"), 1600); },
      () => getSelection().selectAllChildren(copy.querySelector("code")),
    );
  }
});

// ---- Pen: redraws any clean path with a slightly unsteady hand.
const NS = "http://www.w3.org/2000/svg", ruler = document.createElementNS(NS, "path");
function hand(d, seed, amp = 1.3, closed) {
  ruler.setAttribute("d", d);
  const L = ruler.getTotalLength(), n = Math.max(3, Math.round(L / (closed ? 7 : 16))), out = [];
  const wave = (k, s) => amp * (.6 * Math.sin(s / 31 + seed * k) + .4 * Math.sin(s / 13 + seed * k * 2.7));
  for (let i = 0; i <= n; i++) { const s = L * i / n, p = ruler.getPointAtLength(s), f = closed ? 1 : Math.min(1, i / 2, (n - i) / 2); out.push([(p.x + wave(1.3, s) * f).toFixed(1), (p.y + wave(2.1, s) * f).toFixed(1)]); }
  return `M${out[0]}` + out.slice(1, -1).map((q, i) => `Q${q} ${i === n - 2 ? out[n] : [((+q[0] + +out[i + 2][0]) / 2).toFixed(1), ((+q[1] + +out[i + 2][1]) / 2).toFixed(1)]}`).join("") + (closed ? "Z" : "");
}
const box = (x, y, w, h, r, a = `A${r} ${r} 0 0 1`) => `M${x + r} ${y}H${x + w - r}${a} ${x + w} ${y + r}V${y + h - r}${a} ${x + w - r} ${y + h}H${x + r}${a} ${x} ${y + h - r}V${y + r}${a} ${x + r} ${y}Z`;
function pen(el) {
  const w = el.offsetWidth, h = el.offsetHeight, seed = (w * 7 + h * 13) % 97;
  let svg = el.querySelector(":scope > .ink");
  if (!svg) { svg = document.createElementNS(NS, "svg"); svg.setAttribute("class", "ink"); svg.setAttribute("aria-hidden", "true"); el.append(svg); }
  if (el.classList.contains("rule")) { svg.innerHTML = `<path d="${hand(`M0 ${h}H${w}`, seed)}"/>`; return; }
  const d = hand(box(0, 0, w, h, 8), seed, 1.2, true); svg.innerHTML = `<path class="shade" d="${d}"/><path class="face" d="${d}"/>`;
}
const sizes = new ResizeObserver((all) => all.forEach(({ target }) => (target.id === "start" ? rail(target) : pen(target))));
document.querySelectorAll(".pen, .rule, #start").forEach((el) => sizes.observe(el));
function rail(ol) {
  const li = [...ol.children].filter((c) => c.tagName === "LI"), down = innerWidth <= 900;
  const at = li.map((c) => (down ? [18, c.offsetTop + 16] : [c.offsetLeft + 18, 22])), d = `M${at[0]}L${at[2]}`;
  let svg = ol.querySelector(".rail"); if (!svg) { svg = document.createElementNS(NS, "svg"); svg.setAttribute("class", "rail"); svg.setAttribute("aria-hidden", "true"); ol.append(svg); }
  svg.innerHTML = `<path stroke-width="18" d="${hand(d, 3)}"/><path style="stroke:var(--lite)" stroke-width="12.5" d="${hand(d, 5)}"/>` + at.map(([x, y], i) => `<path fill="#fff" stroke-width="3" d="${hand(box(x - 14, y - 14, 28, 28, 14), i + 2, .9, true)}"/>`).join("");
}

// ---- Map. Points are [along, across]; on a narrow screen the two swap and the map runs downwards.
const svg = document.getElementById("map"), now = document.getElementById("now"), what = document.getElementById("what"), act = document.getElementById("do");
const TS = (en, zh) => `<tspan class="l-en">${en}</tspan><tspan class="l-zh">${zh}</tspan>`;
const y = 190, z = 207, up = 66;
const S = {
  start: { p: [70, y], n: ["Requirement", "需求"], w: ["You", "你"] },
  planA: { p: [260, up], n: ["Plan", "计划"], w: ["Fenrir", "Fenrir"], l: "full" },
  planB: { p: [260, y], n: ["Plan", "计划"], w: ["Antigravity", "Antigravity"], l: "full" },
  sign: { p: [440, y], n: ["Sign-off", "确认"], w: ["You", "你"], you: 1, l: "full" },
  buildA: { p: [700, up], n: ["Build", "构建"], w: ["Codex", "Codex"], l: "full" },
  build: { p: [700, y], n: ["Build", "构建"], w: ["Codex", "Codex"], dy: -36, both: 1 },
  review: { p: [920, y], n: ["Review", "审查"], w: ["Antigravity", "Antigravity"], dy: 16, both: 1 },
  ci: { p: [1050, y], n: ["CI", "CI"], w: ["GitHub", "GitHub"], both: 1 },
  merge: { p: [1180, y], n: ["Merge", "合并"], w: ["You", "你"], both: 1, you: 1 },
};
const lines = {
  full: [[[70, y], [1180, y]], [[70, y], [120, y], [200, up], [320, up], [400, y], [440, y]], [[440, y], [540, y], [620, up], [780, up], [860, y], [920, y]]],
  lite: [[[70, y], [100, y], [190, 300], [540, 300], [625, z], [1180, z]]],
};
let tall, trips, line = "lite", stop = 0, t = 1, hold = 0, last = 0, seen = true, legs = [], cards = [];
const xy = ([a, b]) => (tall ? [b === 300 ? 342 : b === up ? 72 : b, a] : [a, b]);
function path(pts, r = 26) {
  const q = pts.map(xy); let d = `M${q[0]}`;
  for (let i = 1; i < q.length - 1; i++) {
    const [p, c, n] = [q[i - 1], q[i], q[i + 1]], cut = (a, b) => { const L = Math.hypot(b[0] - a[0], b[1] - a[1]), k = Math.min(r, L / 2) / L; return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k]; };
    d += `L${cut(c, p)}Q${c} ${cut(c, n)}`;
  }
  return d + `L${q.at(-1)}`;
}
const curve = (...p) => { const q = p.map(xy); return `M${q[0]}C${q[1]} ${q[2]} ${q[3]}`; };
function plan() {
  // On a narrow screen parallel stations are staggered, so that a card never covers the label next to it.
  S.planA.p[0] = tall ? 230 : 260; S.planB.p[0] = tall ? 288 : 260; S.buildA.p[0] = tall ? 644 : 700;
  const a = S.planA.p, b = S.planB.p, c = S.buildA.p, back = curve([920, z], [912, 320], [712, 320], [700, z]);
  const start = { at: ["start"], say: ["Add CSV export to the orders page.", "给订单页增加 CSV 导出。"] };
  const fix = { at: ["build"], s: "back", say: ["Sent back. Codex quotes the fields and adds a test.", "退回。Codex 给字段加引号，并补上测试。"], legs: [back] };
  const found = ["Antigravity finds a bug: a comma in a customer name shifts the columns.", "Antigravity 发现一个问题：客户姓名里有逗号时，列会错位。"];
  const pass = ["CI passes on the pull request.", "Pull request 的 CI 通过。"], ask = ["Review and CI have passed. Merge it?", "审查和 CI 都通过了，要合并吗？"];
  trips = {
    lite: [
      start,
      { at: ["build"], say: ["Codex works in its own worktree and runs the tests.", "Codex 在自己的 worktree 里写代码并跑测试。"], legs: [path([...lines.lite[0].slice(0, 5), [700, z]])] },
      { at: ["review"], say: found, legs: [path([[700, z], [920, z]])] }, fix,
      { at: ["ci"], say: pass, legs: [path([[700, z], [1050, z]])] },
      { at: ["merge"], s: "you", say: ask, legs: [path([[1050, z], [1180, z]])] },
    ],
    full: [
      start,
      { at: ["planA", "planB"], say: ["Fenrir and Antigravity each write a plan without seeing the other's.", "Fenrir 和 Antigravity 各写一份计划，互相看不到对方的。"], legs: [path([[70, y], [120, y], [200, up], a]), path([[70, y], b])] },
      { at: ["sign"], s: "you", say: ["The two plans are now one. Should cancelled orders be exported too?", "两份计划已合成一份。已取消的订单也要导出吗？"], legs: [path([a, [320, up], [400, y], [440, y]]), path([b, [440, y]])], one: 1 },
      { at: ["buildA", "build"], say: ["Codex works on two sub-tickets side by side, each in its own worktree.", "Codex 同时处理两个子工单，各用一个 worktree。"], legs: [path([[440, y], [540, y], [620, up], c]), path([[440, y], [700, y]])], no: ["#43", "#44"] },
      { at: ["review"], say: found, legs: [path([c, [780, up], [860, y], [920, y]]), path([[700, y], [920, y]])], no: ["#43", "#44"], one: 1 }, fix,
      { at: ["review"], say: ["A second review finds nothing more.", "第二轮审查没有发现新问题。"], legs: [path([[700, y], [920, y]])] },
      { at: ["ci"], say: pass, legs: [path([[920, y], [1050, y]])] },
      { at: ["merge"], s: "you", say: ask, legs: [path([[1050, y], [1180, y]])] },
    ],
  };
}
function draw() {
  tall = innerWidth <= 900; plan();
  svg.setAttribute("viewBox", tall ? "-4 24 372 1200" : "0 -6 1250 338");
  const place = (s) => { const [x, yy] = xy(s.p); return s.both ? (tall ? [x + 8, yy] : [x, yy + 8]) : [x, yy]; };
  const label = (s) => {
    const [x, yy] = place(s), v = yy - (s.both ? 60 : 50), d = s.dy || 0;
    return tall ? `<text class="nm" x="${x + (s.both ? 32 : 26)}" y="${yy + d}">${TS(...s.n)}</text><text x="${x + (s.both ? 32 : 26)}" y="${yy + 21 + d}">${TS(...s.w)}</text>`
      : `<text class="nm" text-anchor="middle" x="${x}" y="${v}">${TS(...s.n)}</text><text text-anchor="middle" x="${x}" y="${v + 22}">${TS(...s.w)}</text>`;
  };
  const body = (s, i) => { const [x, yy] = place(s), [w, h] = !s.both ? [30, 30] : tall ? [48, 30] : [30, 48]; return `<path class="body" d="${hand(box(x - w / 2, yy - h / 2, w, h, 14), i + 1, .9, true)}"/>`; };
  const tubes = (l) => ["tube", "paint"].map((c, k) => lines[l].map((p, i) => `<path class="${c}" pathLength="1"${k ? ` style="stroke:var(--${l})"` : ""} d="${hand(path(p), i * 3 + k + 2, 1.5)}"/>`).join("")).join("");
  const tip = [[688, 250], [702, 230], [717, 247]].map(xy);
  svg.innerHTML = ["full", "lite"].map((l) => `<g class="grp" data-l="${l}">${tubes(l)}</g>`).join("")
    + `<path class="loop" d="${hand(curve([920, z], [912, 320], [712, 320], [702, 232]), 4, 1.6)}"/><path class="loop" d="M${tip[0]}L${tip[1]}L${tip[2]}"/>`
    + `<text ${tall ? `x="306" y="816"` : `text-anchor="middle" x="811" y="320"`}>${tall ? TS("back", "退回") : TS("sent back", "退回")}</text>`
    + Object.entries(S).map(([k, s], i) => `<g class="st${s.you ? " you" : ""}" data-st="${k}" tabindex="0" role="button" aria-label="${s.n[0]}, ${s.w[0]}">${body(s, i)}${label(s)}</g>`).join("")
    + `<g id="legs" stroke="none"></g><g id="cards"></g>`;
  arrive(stop, true);
}
function arrive(i, jump) {
  const s = trips[line][i], from = trips[line][i - 1]; stop = i; act.innerHTML = "";
  const at = xy(S.start.p), pts = s.legs || [`M${at}l.1 .1`], no = s.no || [];
  svg.querySelector("#legs").innerHTML = pts.map((d) => `<path d="${d}"/>`).join("");
  svg.querySelector("#cards").innerHTML = pts.map((_, k) => `<g class="card"><path d="${hand(box(-27, -14, 54, 28, 5), k + 6, .9, true)}"/><text y="6">${no[k] || "#42"}</text></g>`).join("");
  // Where the card rests beside its station, at both ends of the leg.
  const rest = (k) => { const st = S[k]; const f = line === "full"; return tall ? (st.both ? (f ? 47 : 64) : 45) : st.both ? (f ? 52 : 35) : st.p[1] === up ? 33 : 38; }, end = (stopAt, k) => rest(stopAt.at[k] || stopAt.at[0]);
  legs = [...svg.querySelectorAll("#legs path")].map((el, k) => [el, el.getTotalLength(), end(from || s, k), end(s, k)]); cards = [...svg.querySelectorAll(".card")];
  svg.querySelectorAll(".grp").forEach((el) => el.classList.toggle("off", el.dataset.l !== line));
  svg.querySelectorAll(".st").forEach((el) => { const l = S[el.dataset.st].l; el.classList.toggle("dim", !!l && l !== line); el.classList.remove("at"); });
  t = jump ? 1 : 0; hold = 0; state(s.s === "back" ? "back" : "run"); move(); if (t === 1) show();
}
const state = (s) => { svg.dataset.s = now.dataset.s = s; };
const button = (key, en, zh) => `<button class="go pen" data-do="${key}">${T(en, zh)}</button>`;
function buttons(html) { act.innerHTML = html; act.querySelectorAll(".pen").forEach((el) => sizes.observe(el)); }
function show() {
  const s = trips[line][stop];
  s.at.forEach((k) => svg.querySelector(`[data-st="${k}"]`).classList.add("at"));
  what.innerHTML = T(...s.say); state(s.s || "run");
  if (s.one) { cards.slice(1).forEach((c) => c.remove()); cards[0].lastChild.textContent = "#42"; cards.length = legs.length = 1; }
  if (s.s === "you") buttons(s.at[0] === "merge" ? button("merge", "Merge", "合并") : button("next", "Yes", "要") + button("next", "No", "不要"));
}
function move() {
  const e = t < .5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
  legs.forEach(([el, L, a, b], i) => {
    const p = el.getPointAtLength(L * e), k = Math.min(1, Math.min(L * e, L - L * e) / 45), off = (e < .5 ? a : b) * (1 - k * k * (3 - 2 * k));
    cards[i].setAttribute("transform", `translate(${(p.x - (tall ? off : 0)).toFixed(1)} ${(p.y + (tall ? 0 : off)).toFixed(1)})`);
  });
}
function tick(time) {
  const dt = Math.min(50, time - last); last = time;
  if (seen) {
    if (t < 1) { t = Math.min(1, t + dt / Math.max(900, Math.max(...legs.map((l) => l[1])) * 2.8)); move(); if (t === 1) show(); }
    else if (trips[line][stop].s !== "you" && (hold += dt) > 2600) arrive(stop + 1);
  }
  requestAnimationFrame(tick);
}
function choose(l) { line = l; document.querySelectorAll("[data-line]").forEach((b) => b.setAttribute("aria-pressed", b.dataset.line === l)); }
document.querySelector(".pick").addEventListener("click", (e) => { const b = e.target.closest("[data-line]"); if (b) { choose(b.dataset.line); arrive(CALM ? 1 : 0, true); } });
act.addEventListener("click", (e) => {
  const k = e.target.closest("[data-do]")?.dataset.do;
  if (k === "next") arrive(stop + 1, CALM);
  if (k === "merge") { state("done"); what.innerHTML = T("Merged into main.", "已合并到 main。"); buttons(button("again", "Play again", "再看一次")); }
  if (k === "again") arrive(0, true);
});
const go = (e) => { const g = e.target.closest?.("[data-st]"); if (!g) return; const k = g.dataset.st, find = () => trips[line].findIndex((s) => s.at.includes(k)); if (find() < 0) choose("full"); arrive(find(), true); };
svg.addEventListener("click", go); svg.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); go(e); } });
svg.addEventListener("animationend", () => svg.classList.remove("fresh"), { once: true });
new IntersectionObserver(([e]) => { seen = e.isIntersecting; }).observe(svg);
addEventListener("resize", () => { if (tall !== innerWidth <= 900) draw(); });
draw(); if (!CALM) requestAnimationFrame(tick);
