import { useState } from "preact/hooks";
import type { AgentLane, BoardTask, RunDetail } from "../../src/board/types.js";
import {
  contextMeter,
  type DockState,
  isLiveLane,
  sortLanes,
  summarizeLanes,
} from "../lib/dock.js";
import {
  clock,
  dur,
  money,
  tidyPaths,
  tokens,
  usagePair,
} from "../lib/format.js";
import { useT } from "../lib/i18n.js";
import { modelAndEffort } from "../lib/role-models.js";
import { Icon, StatusToken, Who } from "./common.js";

/** Status color for a lane's dot on the collapsed strip. */
function laneToken(lane: AgentLane): string {
  return lane.status === "succeeded"
    ? "done"
    : lane.status === "failed"
      ? "failed"
      : "running";
}

export function Lane({ lane, now }: { lane: AgentLane; now: number }) {
  const t = useT(),
    [open, setOpen] = useState<number | null>(null),
    live = lane.status === "starting" || lane.status === "running",
    u = lane.usage,
    meter = contextMeter(u),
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
        <Who name={lane.role} />
        <span class="vendor">{lane.kind}</span>
        <StatusToken status={token} label={t(`lane.${lane.status}`)} />
        {lane.attempt > 1 && (
          <span
            class="vendor"
            title={
              lane.new_session
                ? t(`newSession.${lane.new_session}`)
                : t("resumed")
            }
          >
            #{lane.attempt}
            {lane.new_session && ` ${t("newSession")}`}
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
          title={[
            t(
              lane.model_source === "agent"
                ? "model.agent"
                : lane.model_source === "config"
                  ? "model.config"
                  : "model.default",
            ),
            lane.effort && t("model.effort", { level: lane.effort }),
          ]
            .filter(Boolean)
            .join("\n")}
        >
          {modelAndEffort(lane.model || t("vendorDefault"), lane.effort)}
        </span>
        {lane.home && (
          <span class="home" title={t("roleModels.home")}>
            {lane.home}
          </span>
        )}
        {u &&
          (u.input_tokens !== undefined || u.output_tokens !== undefined) && (
            <span title={t("usageTitle")}>
              ↑{u.input_tokens === undefined ? "–" : tokens(u.input_tokens)} ↓
              {u.output_tokens === undefined ? "–" : tokens(u.output_tokens)}
            </span>
          )}
        {u?.cost && (
          <span class="money" title={t("costTitle")}>
            {money(u.cost)}
          </span>
        )}
        {meter && (
          <span
            class="ctx"
            title={t("contextTitle", {
              used: tokens(meter.used),
              size: tokens(meter.size),
            })}
          >
            <span class="ctx-bar">
              <i style={{ width: `${meter.percent}%` }} />
            </span>
            <em>{meter.percent}%</em>
          </span>
        )}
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
              <span
                class={`s${a.kind === "message" ? "" : " code"}`}
                title={a.summary}
              >
                {tidyPaths(a.summary)}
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
/** A run file: opens it, or in a static export (no openFile) shows its path only. */
function FileChip({
  path,
  label,
  openFile,
}: {
  path: string;
  label: string;
  openFile: ((path: string) => void) | null;
}) {
  return openFile ? (
    <button
      type="button"
      class="file"
      title={path}
      onClick={() => openFile(path)}
    >
      {label}
    </button>
  ) : (
    <span class="file" title={path}>
      {label}
    </span>
  );
}

/** The selected task's facts and files, on top of the open dock. */
function TaskDetail({
  task,
  runId,
  onClose,
  openFile,
}: {
  task: BoardTask;
  runId: string;
  onClose: () => void;
  openFile: ((path: string) => void) | null;
}) {
  const t = useT();
  return (
    <section class="task-detail" aria-label={t("task")}>
      <div class="detail-head">
        <StatusToken status={task.status} label={t(`task.${task.status}`)} />
        <span class="id">{task.id}</span>
        <h3>{task.title}</h3>
        <button
          type="button"
          class="x"
          aria-label={t("closeTask")}
          onClick={onClose}
        >
          ×
        </button>
      </div>
      <dl class="facts">
        <div>
          <dt>{t("fact.owner")}</dt>
          <dd>
            <Who name={task.owner} />
          </dd>
        </div>
        {task.after.length > 0 && (
          <div>
            <dt>{t("fact.after")}</dt>
            <dd class="mono">{task.after.join(", ")}</dd>
          </div>
        )}
        {task.verdict && (
          <div>
            <dt>{t("fact.verdict")}</dt>
            <dd>{t(`verdict.${task.verdict}`)}</dd>
          </div>
        )}
        {task.sent_back_by && (
          <div>
            <dt>{t("fact.sentBy")}</dt>
            <dd class="mono">{task.sent_back_by}</dd>
          </div>
        )}
      </dl>
      {task.note && <p class="note">{task.note}</p>}
      {task.refs.length > 0 && (
        <div class="files">
          {task.refs.map((p) => (
            <FileChip
              path={p}
              label={p.replace(`.fenrir/runs/${runId}/`, "")}
              openFile={openFile}
            />
          ))}
        </div>
      )}
    </section>
  );
}

/** The run's files when no task is selected. */
function RunFiles({
  detail,
  openFile,
}: {
  detail: RunDetail;
  openFile: ((path: string) => void) | null;
}) {
  const id = detail.summary.id,
    files = detail.files.filter(
      (f) => !f.startsWith(`.fenrir/runs/${id}/prompts/`),
    );
  if (!files.length) return null;
  return (
    <div class="files">
      {files.map((p) => (
        <FileChip
          path={p}
          label={p.replace(`.fenrir/runs/${id}/`, "")}
          openFile={openFile}
        />
      ))}
    </div>
  );
}

/** The collapsed dock: one dot per lane, live ones pulse, and the live count. */
function DockStrip({
  lanes,
  live,
  onOpen,
}: {
  lanes: readonly AgentLane[];
  live: number;
  onOpen: () => void;
}) {
  const t = useT();
  return (
    <button
      type="button"
      class="strip"
      aria-label={t("openDock")}
      title={t("openDock")}
      onClick={onOpen}
    >
      <span class="chev">«</span>
      <span class="vert">{t("dockLabel")}</span>
      <span class="dots-col">
        {sortLanes(lanes).map((lane) => (
          <i
            key={lane.key}
            class={`dot-s ${isLiveLane(lane) ? "live" : `s-${laneToken(lane)}`}`}
            title={`${lane.role} · ${lane.kind} · ${t(`lane.${lane.status}`)}`}
          />
        ))}
      </span>
      {live > 0 && (
        <span class="cnt" title={t("dockLiveAria", { n: live })}>
          {live}
        </span>
      )}
    </button>
  );
}

/** The right agent dock: a strip when collapsed; the selected task and lanes when open. */
export function AgentDock({
  detail,
  dock,
  now,
  onSetOpen,
  onCloseTask,
  openFile,
}: {
  detail: RunDetail;
  dock: DockState;
  now: number;
  onSetOpen: (open: boolean) => void;
  onCloseTask: () => void;
  openFile: ((path: string) => void) | null;
}) {
  const t = useT(),
    task = detail.tasks.find((x) => x.id === dock.selectedTaskId),
    lanes = task
      ? detail.lanes.filter((lane) => task.lanes.includes(lane.key))
      : detail.lanes,
    totals = summarizeLanes(lanes);
  if (!dock.open) {
    return (
      <aside class="dock" aria-label={t("dockLabel")}>
        <DockStrip
          lanes={detail.lanes}
          live={summarizeLanes(detail.lanes).live}
          onOpen={() => onSetOpen(true)}
        />
      </aside>
    );
  }
  return (
    <aside class="dock" aria-label={t("agentActivity")}>
      <div class="dock-head">
        <h2>{t("agentActivity")}</h2>
        <button
          type="button"
          class="x"
          aria-label={t("closeDock")}
          title={t("closeDock")}
          onClick={() => onSetOpen(false)}
        >
          »
        </button>
      </div>
      <div class="dock-sum">
        <span class={totals.live ? "live" : undefined}>
          {t("dockSummary", { live: totals.live, total: totals.total })}
        </span>
        {(totals.input_tokens !== undefined ||
          totals.output_tokens !== undefined) && (
          <span title={t("usageTitle")}>{usagePair(totals)}</span>
        )}
        {totals.cost && (
          <span class="money" title={t("costTitle")}>
            {money(totals.cost)}
          </span>
        )}
      </div>
      <div class="dock-body">
        {task ? (
          <TaskDetail
            task={task}
            runId={detail.summary.id}
            onClose={onCloseTask}
            openFile={openFile}
          />
        ) : (
          <RunFiles detail={detail} openFile={openFile} />
        )}
        {lanes.length ? (
          sortLanes(lanes).map((lane) => (
            <Lane
              key={lane.key}
              lane={lane}
              now={detail.as_of ? Date.parse(detail.as_of) : now}
            />
          ))
        ) : (
          <div class="muted">{t(task ? "noAgentForTask" : "noAgents")}</div>
        )}
      </div>
    </aside>
  );
}
