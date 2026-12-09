import { useEffect, useRef, useState } from "preact/hooks";
import type {
  AgentLane,
  BoardOverview,
  BoardTask,
  RunDetail,
} from "../../src/board/types.js";
import { Tools } from "../components/chrome.js";
import { Icon, StatusToken } from "../components/common.js";
import { caption, replayCaption } from "../flow/caption.js";
import { ago, clock, dur, money, tokens } from "../lib/format.js";
import { useT } from "../lib/i18n.js";
import { spaceOwnedByTarget } from "../lib/keys.js";
import { useNow } from "../lib/store.js";
import { runHeading, runStatusKey } from "../lib/tracking.js";
import { Graph } from "./Graph.js";

const phases = ["plan", "signoff", "build", "review", "ci", "merge"];
function Lane({ lane, now }: { lane: AgentLane; now: number }) {
  const t = useT(),
    [open, setOpen] = useState<number | null>(null),
    live = lane.status === "starting" || lane.status === "running",
    u = lane.usage,
    token =
      lane.status === "succeeded"
        ? "done"
        : lane.status === "failed"
          ? "failed"
          : "running";
  return (
    <section
      class={`lane${live ? " live" : ""}`}
      aria-label={t("laneAria", { role: lane.role, n: lane.attempt })}
    >
      <div class="lane-head">
        <span class="role">{lane.role}</span>
        <span class="vendor">{lane.kind}</span>
        <StatusToken status={token} label={t(`lane.${lane.status}`)} />
        {lane.attempt > 1 && (
          <span class="vendor" title={t("resumed")}>
            #{lane.attempt}
          </span>
        )}
        <span class="time">
          {dur(
            (lane.ended_at ? Date.parse(lane.ended_at) : now) -
              Date.parse(lane.started_at || lane.dispatched_at),
          )}
        </span>
        {lane.task && <span class="task">{lane.task}</span>}
      </div>
      <div class="lane-meta">
        <span
          class={`model${lane.model ? "" : " default"}`}
          title={t(
            lane.model_source === "agent"
              ? "model.agent"
              : lane.model_source === "config"
                ? "model.config"
                : "model.default",
          )}
        >
          {lane.model || t("vendorDefault")}
        </span>
        {u &&
          (u.input_tokens !== undefined || u.output_tokens !== undefined) && (
            <span title={t("usageTitle")}>
              ↑{u.input_tokens === undefined ? "–" : tokens(u.input_tokens)} ↓
              {u.output_tokens === undefined ? "–" : tokens(u.output_tokens)}
            </span>
          )}
        {u?.cost && <span title={t("costTitle")}>{money(u.cost)}</span>}
      </div>
      {live && <div class="scan" aria-hidden="true" />}
      {lane.activities.length ? (
        <ol
          class="feed"
          aria-label={t("laneActivityAria", { role: lane.role })}
        >
          {lane.activities.map((a, i) => (
            <li
              class={a.detail ? "d" : undefined}
              title={t(`kind.${a.kind}`)}
              onClick={() => setOpen(open === i ? null : i)}
              onKeyDown={(e) => {
                if (e.key === "Enter") setOpen(open === i ? null : i);
              }}
            >
              <span class="at">{clock(a.at)}</span>
              <span class="k">
                <Icon name={a.kind} />
              </span>
              <span class={`s${a.kind === "message" ? "" : " code"}`}>
                {a.summary}
              </span>
              <span
                class={`st s-${a.state === "failed" ? "failed" : a.state === "completed" ? "done" : "running"}`}
              >
                {a.state && (
                  <Icon
                    name={
                      a.state === "failed"
                        ? "failed"
                        : a.state === "completed"
                          ? "done"
                          : "running"
                    }
                    label={t(`state.${a.state}`)}
                  />
                )}
              </span>
              {open === i && a.detail && <pre>{a.detail}</pre>}
            </li>
          ))}
        </ol>
      ) : (
        <div class="muted">
          {t(
            lane.from_run_json
              ? "fromRunJson"
              : live
                ? "waitingFirst"
                : "noActivity",
          )}
        </div>
      )}
      {lane.activity_total > lane.activities.length && (
        <div class="muted">
          {t("moreActions", {
            n: lane.activity_total - lane.activities.length,
          })}
        </div>
      )}
    </section>
  );
}
export function TaskRows({
  tasks,
  selected,
  select,
  now,
  ownerLabel,
}: {
  tasks: BoardTask[];
  selected: string | null;
  select: (id: string) => void;
  now: number;
  ownerLabel?: (owner: string) => string;
}) {
  const t = useT();
  return (
    <section class="panel tasks" aria-label={t("tasks")}>
      <h2 class="label">{t("tasks")}</h2>
      {tasks.map((task) => (
        // biome-ignore lint/a11y/useSemanticElements: Graph selection uses the existing task row layout.
        // biome-ignore lint/a11y/useAriaPropsSupportedByRole: Selection is shared with the graph.
        <div
          class={`task-row${task.status === "done" || task.status === "dropped" ? " closed" : ""}`}
          role="button"
          tabIndex={0}
          aria-selected={task.id === selected}
          onClick={() => select(task.id)}
          onKeyDown={(e) => {
            if (e.key === "Enter") select(task.id);
          }}
        >
          <span>
            <StatusToken
              status={task.status}
              label={t(`task.${task.status}`)}
            />
          </span>
          <span class="t">
            <b title={task.title}>{task.title}</b>
            <span>
              {task.id}
              {task.after.length ? ` ← ${task.after.join(", ")}` : ""}
            </span>
          </span>
          <span class="c">
            {ownerLabel
              ? ownerLabel(task.owner)
              : task.owner === "user" || task.owner === "host"
                ? t(`owner.${task.owner}`)
                : task.owner}
          </span>
          <span class="c">{task.current_lane || "—"}</span>
          <span class="c">{ago(task.last_activity_at, now, t)}</span>
        </div>
      ))}
    </section>
  );
}
export function RunView({
  detail,
  overview,
  openFile,
  liveTick = 0,
}: {
  detail: RunDetail;
  overview: BoardOverview;
  openFile: (path: string) => void;
  liveTick?: number;
}) {
  const t = useT(),
    [selected, setSelected] = useState<string | null>(null),
    [replay, setReplay] = useState<{
      step: number;
      detail: RunDetail;
      armed: boolean;
    } | null>(null),
    [playing, setPlaying] = useState(false),
    [speed, setSpeed] = useState(1),
    seq = useRef(0),
    now = useNow(true),
    d = replay?.detail ?? detail,
    steps = detail.flow_steps,
    sum = d.summary,
    c = sum.counts,
    idx = phases.indexOf(sum.phase || ""),
    task = d.tasks.find((x) => x.id === selected),
    lanes = task ? d.lanes.filter((l) => task.lanes.includes(l.key)) : d.lanes,
    heading = runHeading(overview, sum.id, sum.title),
    title = heading.title;
  async function seek(step: number, armed = false) {
    const n = Math.max(0, Math.min(steps.length, step)),
      request = ++seq.current,
      until = n ? (steps[n - 1]?.index ?? 0) : 0;
    const r = await fetch(
      `/api/runs/${encodeURIComponent(detail.summary.id)}?until=${until}`,
    );
    if (!r.ok) throw new Error("Replay request failed");
    const data = (await r.json()) as RunDetail;
    if (request === seq.current) setReplay({ step: n, detail: data, armed });
  }
  useEffect(() => {
    if (!playing) return;
    const next = (replay?.step ?? 0) + 1;
    if (next > steps.length) {
      setPlaying(false);
      return;
    }
    const timer = setTimeout(() => {
      void seek(next, true).catch(() => setPlaying(false));
    }, 950 / speed);
    return () => clearTimeout(timer);
  }, [playing, replay, speed]);
  // A restart is a jump, not a step: no effects carry over from the end.
  const restart = () => {
    void seek(0)
      .then(() => setPlaying(true))
      .catch(() => setPlaying(false));
  };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (
        event.code !== "Space" ||
        !steps.length ||
        spaceOwnedByTarget(
          event.target as HTMLElement | null,
          event.defaultPrevented,
        )
      )
        return;
      event.preventDefault();
      if (!replay || replay.step === steps.length) restart();
      else setPlaying((value) => !value);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [replay?.step, steps.length]);
  const cap = replay
    ? replayCaption(d, replay.step, t, now)
    : caption(d, now, t);
  return (
    <>
      <header class="panel top">
        <div class="top-row">
          <h1 class="name rt">
            <span class="rt-issue">
              {heading.numbers.length > 0 && (
                <>
                  <b class="knum">
                    {heading.numbers.map((number, index) => (
                      <span>
                        {index ? " · " : ""}#{number}
                      </span>
                    ))}
                  </b>{" "}
                </>
              )}
              {title}
            </span>
            <span class="rt-run mono">{sum.id}</span>
          </h1>
          <StatusToken
            status={runStatusKey(sum.status)}
            label={t(`run.${sum.status}`)}
          />
          {c.total > 0 && (
            <span class="progress">
              {c.done} / {c.total}
              <span class="meter">
                <i
                  style={{ width: `${Math.round((c.done / c.total) * 100)}%` }}
                />
              </span>
            </span>
          )}
          <Tools />
        </div>
        {d.phases.length > 0 && (
          <ol class="phases" aria-label={t("phaseAria")}>
            {phases.map((phase, i) => (
              <li
                class={i < idx ? "past" : i === idx ? "now" : ""}
                aria-current={i === idx ? "step" : undefined}
              >
                <span class="n">{String(i + 1).padStart(2, "0")}</span>
                {t(`phase.${phase}`)}
              </li>
            ))}
          </ol>
        )}
        {sum.waiting.length > 0 && (
          <div class="ask" role="status">
            <StatusToken status="waiting-user" label={t("task.waiting-user")} />
            {sum.waiting.map((w) => (
              <button type="button" onClick={() => setSelected(w.id)}>
                {w.title}
              </button>
            ))}
          </div>
        )}
        {sum.warnings.map((w) => (
          <div class="warn" role="status">
            {t(`msg.${w.code}`, w.vars)}
          </div>
        ))}
      </header>
      {(d.tasks.length > 0 || d.event_count > 0 || replay) && (
        <section class="panel">
          <div class="flow-head">
            <h2 class="label">{t("workflow")}</h2>
            {!replay && steps.length > 0 && (
              <button
                type="button"
                class="tool"
                data-play="true"
                aria-pressed="false"
                onClick={() => {
                  void seek(0)
                    .then(() => setPlaying(true))
                    .catch(() => setPlaying(false));
                }}
              >
                <Icon name="play" />
                {t("replay")}
              </button>
            )}
            {d.decisions.length > 0 && (
              <div class="card">
                <h3>{t("decisions")}</h3>
                <ol>
                  {d.decisions.map((x) => (
                    <li>
                      <span class="id">{x.ref}</span>
                      <span class="txt">{x.note}</span>
                    </li>
                  ))}
                </ol>
              </div>
            )}
          </div>
          <Graph
            detail={d}
            tasks={d.tasks}
            layoutTasks={detail.tasks}
            selected={selected}
            select={setSelected}
            liveTick={liveTick}
            replayArm={replay?.armed}
          />
          <div class="caption">
            {cap.step && <span class="step">{cap.step}</span>}
            <span class="what">{cap.text}</span>
            {replay &&
              "note" in cap &&
              typeof cap.note === "string" &&
              cap.note && (
                <span class="note" title={cap.note}>
                  {cap.note}
                </span>
              )}
          </div>
          {replay && (
            <div class="replay">
              <button
                type="button"
                class="tool"
                onClick={() => {
                  if (replay?.step === steps.length) restart();
                  else setPlaying(!playing);
                }}
              >
                {t(playing ? "pause" : "play")}
              </button>
              <button
                type="button"
                class="tool"
                aria-label={t("stepBack")}
                onClick={() => {
                  setPlaying(false);
                  void seek((replay?.step ?? steps.length) - 1);
                }}
              >
                <Icon name="prev" />
              </button>
              <button
                type="button"
                class="tool"
                aria-label={t("stepForward")}
                onClick={() => {
                  setPlaying(false);
                  void seek((replay?.step ?? 0) + 1, true);
                }}
              >
                <Icon name="next" />
              </button>
              <input
                type="range"
                min={0}
                max={steps.length}
                value={replay?.step ?? steps.length}
                aria-label={t("replayPosition")}
                onInput={(e) => {
                  setPlaying(false);
                  void seek(Number(e.currentTarget.value));
                }}
              />
              <span>
                {replay?.step ?? steps.length} / {steps.length}
              </span>
              <span class="speed">
                {[1, 2, 4].map((n) => (
                  <button
                    type="button"
                    aria-pressed={speed === n}
                    onClick={() => setSpeed(n)}
                  >
                    {n}×
                  </button>
                ))}
              </span>
              <button
                type="button"
                class="tool"
                onClick={() => {
                  seq.current++;
                  setPlaying(false);
                  setReplay(null);
                }}
              >
                {t("backToLive")}
              </button>
            </div>
          )}
        </section>
      )}
      <div class="lower">
        <TaskRows
          tasks={d.tasks}
          selected={selected}
          select={setSelected}
          now={d.as_of ? Date.parse(d.as_of) : now}
        />
        <aside class="panel side">
          <div class="side-head">
            <h2>{task?.title || t("agents")}</h2>
            {task && (
              <button
                type="button"
                class="x"
                aria-label={t("closeTask")}
                onClick={() => setSelected(null)}
              >
                ×
              </button>
            )}
          </div>
          <div class="side-body">
            {task && (
              <dl class="facts">
                <dt>{t("fact.status")}</dt>
                <dd>
                  <StatusToken
                    status={task.status}
                    label={t(`task.${task.status}`)}
                  />
                </dd>
                <dt>{t("fact.owner")}</dt>
                <dd>{task.owner}</dd>
                {task.after.length > 0 && (
                  <>
                    <dt>{t("fact.after")}</dt>
                    <dd>{task.after.join(", ")}</dd>
                  </>
                )}
                {task.note && (
                  <>
                    <dt>{t("fact.note")}</dt>
                    <dd>{task.note}</dd>
                  </>
                )}
                {task.verdict && (
                  <>
                    <dt>{t("fact.verdict")}</dt>
                    <dd>{t(`verdict.${task.verdict}`)}</dd>
                  </>
                )}
                {task.sent_back_by && (
                  <>
                    <dt>{t("fact.sentBy")}</dt>
                    <dd>{task.sent_back_by}</dd>
                  </>
                )}
              </dl>
            )}
            <div class="files">
              {(task
                ? task.refs
                : d.files.filter(
                    (f) =>
                      !f.startsWith(`.fenrir/runs/${d.summary.id}/prompts/`),
                  )
              ).map((p) => (
                <button
                  type="button"
                  class="file"
                  title={p}
                  onClick={() => openFile(p)}
                >
                  {p.replace(`.fenrir/runs/${d.summary.id}/`, "")}
                </button>
              ))}
            </div>
            {lanes.length ? (
              lanes
                .slice()
                .reverse()
                .map((lane) => (
                  <Lane
                    key={lane.key}
                    lane={lane}
                    now={d.as_of ? Date.parse(d.as_of) : now}
                  />
                ))
            ) : (
              <div class="muted">{t(task ? "noAgentForTask" : "noAgents")}</div>
            )}
          </div>
        </aside>
      </div>
    </>
  );
}
