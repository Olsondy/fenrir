import { useEffect, useRef, useState } from "preact/hooks";
import type {
  BoardOverview,
  BoardTask,
  RunDetail,
} from "../../src/board/types.js";
import { AgentDock } from "../components/AgentDock.js";
import { BackLink, IssueNumbers, Tools } from "../components/chrome.js";
import { Icon, StatusToken, Who } from "../components/common.js";
import { SettingsButton } from "../components/Settings.js";
import { caption, replayCaption } from "../flow/caption.js";
import {
  dockCloseTask,
  dockSelectTask,
  dockSetOpen,
  initialDockState,
  readDockPref,
  writeDockPref,
} from "../lib/dock.js";
import { ago, tokens } from "../lib/format.js";
import { useT } from "../lib/i18n.js";
import { spaceOwnedByTarget } from "../lib/keys.js";
import type { LoadFrame } from "../lib/replay.js";
import { modelAndEffort } from "../lib/role-models.js";
import { useNow } from "../lib/store.js";
import type { LoadMessage } from "../lib/talk.js";
import { runCost, runHeading, runStatusKey } from "../lib/tracking.js";
import { Graph } from "./Graph.js";
import { Messages } from "./Messages.js";

const views = {
  graph: "viewGraph",
  messages: "viewMessages",
  list: "viewList",
} as const;
type View = keyof typeof views;
const phases = ["plan", "signoff", "build", "review", "ci", "merge"];
export function TaskRows({
  tasks,
  selected,
  select,
  now,
  ownerLabel,
  embedded = false,
}: {
  tasks: BoardTask[];
  selected: string | null;
  select: (id: string) => void;
  now: number;
  ownerLabel?: (owner: string) => string;
  /** Inside the flow panel (the list view): no panel of its own and no heading. */
  embedded?: boolean;
}) {
  const t = useT();
  return (
    <section
      class={embedded ? "tasks embedded" : "panel tasks"}
      aria-label={t("tasks")}
    >
      {!embedded && <h2 class="label">{t("tasks")}</h2>}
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
            {ownerLabel ? ownerLabel(task.owner) : <Who name={task.owner} />}
          </span>
          <span class="c">{task.current_lane || "—"}</span>
          <span class="c">{ago(task.last_activity_at, now, t)}</span>
        </div>
      ))}
    </section>
  );
}
/** What the whole run used so far, and what its host is doing. */
function RunFacts({ detail }: { detail: RunDetail }) {
  const t = useT(),
    { usage, host } = detail.summary,
    hostRan = host && modelAndEffort(host.model, host.effort),
    cost = runCost(detail);
  return (
    <div class="run-facts">
      {host && host.state !== "closed" && (
        <span
          class={`hoststate h-${host.state}`}
          title={[
            t("facts.turns", { turns: host.turns }),
            hostRan && t("hostRan", { what: hostRan }),
          ]
            .filter(Boolean)
            .join("\n")}
        >
          {t(`host.${host.state}`)}
        </span>
      )}
      {usage?.input_tokens !== undefined && (
        <span>
          {t("facts.input")} <b>{tokens(usage.input_tokens)}</b>
        </span>
      )}
      {usage?.output_tokens !== undefined && (
        <span>
          {t("facts.output")} <b>{tokens(usage.output_tokens)}</b>
        </span>
      )}
      {cost && (
        <span title={t(cost.partial ? "facts.partialTitle" : "costTitle")}>
          {t("facts.cost")}{" "}
          <b class="money">
            {cost.partial
              ? t("facts.atLeast", { cost: cost.amount })
              : cost.amount}
          </b>
        </span>
      )}
    </div>
  );
}
export function RunView({
  detail,
  overview,
  openSettings,
  openFile,
  loadFrame,
  loadMessage,
  liveTick = 0,
  task,
}: {
  detail: RunDetail;
  overview: BoardOverview;
  openSettings: () => void;
  /** Opens a run file; null in a static export, where files show their path only. */
  openFile: ((path: string) => void) | null;
  loadFrame: LoadFrame;
  /** Loads a whole message; null in a static export. */
  loadMessage: LoadMessage | null;
  liveTick?: number;
  /** The task that the address selects. */
  task?: string | undefined;
}) {
  const t = useT(),
    [dock, setDock] = useState(() => initialDockState(readDockPref())),
    [view, setView] = useState<View>("graph"),
    selected = dock.selectedTaskId,
    setSelected = (id: string) => setDock((s) => dockSelectTask(s, id)),
    closeTask = () => setDock(dockCloseTask),
    setDockOpen = (open: boolean) => {
      setDock((s) => dockSetOpen(s, open));
      writeDockPref(open);
    },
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
    idx = phases.indexOf(sum.phase || ""),
    heading = runHeading(overview, sum.id, sum.title, sum.requirement_title),
    title = heading.title;
  useEffect(() => {
    if (task) setSelected(task);
  }, [task]);
  async function seek(step: number, armed = false) {
    const n = Math.max(0, Math.min(steps.length, step)),
      request = ++seq.current,
      until = n ? (steps[n - 1]?.index ?? 0) : 0;
    const data = await loadFrame(until);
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
  // The task list has no replay: it gives way to the graph.
  const restart = () => {
    setView((current) => (current === "list" ? "graph" : current));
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
    <div class={`run-layout${dock.open ? " dock-open" : ""}`}>
      <div class="run-main">
        <header class="panel top">
          <div class="top-row">
            <BackLink />
            <Tools>
              <SettingsButton onOpen={openSettings} />
            </Tools>
          </div>
          <div class="top-row hero-row">
            <IssueNumbers
              numbers={heading.numbers}
              repo={overview.tracker.repo}
            />
            <StatusToken
              status={runStatusKey(sum.status)}
              label={t(`run.${sum.status}`)}
            />
            {sum.level && (
              <span class={`level l-${sum.level}`}>
                {t(`level.${sum.level}`)}
              </span>
            )}
            <RunFacts detail={d} />
          </div>
          <h1 class="name rt">
            <span class="rt-issue" title={title}>
              {title}
            </span>
            <span class="rt-run mono">{sum.id}</span>
          </h1>
          {d.phases.length > 0 && (
            <ol
              class={`phases${sum.status === "waiting-user" ? " wait" : sum.status === "done" ? " finished" : ""}`}
              aria-label={t("phaseAria")}
            >
              {phases.map((phase, i) => (
                <li
                  class={i < idx ? "past" : i === idx ? "now" : ""}
                  aria-current={i === idx ? "step" : undefined}
                >
                  <span class="ph">
                    <span class="n">{String(i + 1).padStart(2, "0")}</span>
                    {t(`phase.${phase}`)}
                  </span>
                </li>
              ))}
            </ol>
          )}
          {sum.waiting.length > 0 && (
            <div class="ask" role="status">
              <StatusToken
                status="waiting-user"
                label={t("task.waiting-user")}
              />
              {sum.waiting.map((w) => (
                <button type="button" onClick={() => setSelected(w.id)}>
                  {w.title}
                </button>
              ))}
            </div>
          )}
          {sum.host?.state === "blocked" && (
            <div class="warn stuck" role="status">
              {t("host.blocked")}: {sum.host.note}
            </div>
          )}
          {sum.host?.state === "interrupted" && (
            <div class="warn stuck" role="status">
              {t("host.interrupted")}:{" "}
              {t("interruptedFix", {
                command: `fenrir host resume --run ${sum.id}`,
              })}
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
              <div class="view-switch" title={t("flowViewAria")}>
                {(Object.keys(views) as View[]).map((v) => (
                  <button
                    type="button"
                    // The task list waits until a replay ends.
                    disabled={v === "list" && Boolean(replay)}
                    aria-pressed={view === v}
                    onClick={() => setView(v)}
                  >
                    {t(views[v])}
                  </button>
                ))}
              </div>
              {!replay && steps.length > 0 && (
                <button
                  type="button"
                  class="tool"
                  data-play="true"
                  aria-pressed="false"
                  onClick={restart}
                >
                  <Icon name="play" />
                  {t("replay")}
                </button>
              )}
              {view !== "messages" && d.decisions.length > 0 && (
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
            {view === "messages" ? (
              <Messages
                detail={d}
                select={setSelected}
                now={d.as_of ? Date.parse(d.as_of) : now}
                load={loadMessage}
              />
            ) : view === "graph" ? (
              <Graph
                detail={d}
                tasks={d.tasks}
                layoutTasks={detail.tasks}
                selected={selected}
                select={setSelected}
                liveTick={liveTick}
                replayArm={replay?.armed}
              />
            ) : (
              <TaskRows
                tasks={d.tasks}
                selected={selected}
                select={setSelected}
                now={d.as_of ? Date.parse(d.as_of) : now}
                embedded
              />
            )}
            {/* Live, the end of the messages already says what the caption would. */}
            {(replay || view !== "messages") && (
              <div class={`caption${cap.waiting ? " wait" : ""}`}>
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
            )}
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
      </div>
      <AgentDock
        detail={d}
        dock={dock}
        now={now}
        onSetOpen={setDockOpen}
        onCloseTask={closeTask}
        openFile={openFile}
      />
    </div>
  );
}
