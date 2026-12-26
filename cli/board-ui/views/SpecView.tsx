import { useEffect, useState } from "preact/hooks";
import type { SpecDetail } from "../../src/board/types.js";
import { Tools } from "../components/chrome.js";
import { Icon, StatusToken } from "../components/common.js";
import { ticketLaneName } from "../flow/layout.js";
import { clock, githubUrl } from "../lib/format.js";
import { useT } from "../lib/i18n.js";
import { useNow } from "../lib/store.js";
import { runStatusKey } from "../lib/tracking.js";
import { Graph } from "./Graph.js";
import { TaskRows } from "./RunView.js";
export function SpecView({
  detail,
  task: addressed,
}: {
  detail: SpecDetail;
  /** The ticket that the address selects. */
  task?: string | undefined;
}) {
  const t = useT(),
    [selected, setSelected] = useState<string | null>(null),
    [showDone, setShowDone] = useState(detail.tasks.length <= 12),
    now = useNow(false),
    sp = detail.spec,
    pct = sp.progress.total
      ? Math.round((sp.progress.done / sp.progress.total) * 100)
      : 0,
    task = detail.tasks.find((item) => item.id === selected),
    ticket = task?.ticket,
    shown = showDone
      ? detail.tasks
      : detail.tasks.filter(
          (item) => item.status !== "done" && item.status !== "dropped",
        ),
    status =
      sp.state === "closed"
        ? "done"
        : sp.status === "idle"
          ? sp.counts.ready
            ? "ready"
            : sp.counts.planned
              ? "planned"
              : "idle"
          : runStatusKey(sp.status),
    href = githubUrl(sp.url),
    ticketHref = githubUrl(ticket?.url);
  useEffect(() => {
    if (addressed) setSelected(addressed);
  }, [addressed]);
  const counts = [
    "waiting_user",
    "running",
    "rework",
    "checking",
    "failed",
    "ready",
    "planned",
    "done",
    "dropped",
  ] as const;
  return (
    <>
      <header class="panel top">
        <div class="top-row spec-row">
          <h1 class="spec-title" title={sp.title}>
            {sp.title}
          </h1>
          <StatusToken
            status={status}
            label={t(
              status === "done" || status === "ready" || status === "planned"
                ? `task.${status}`
                : `run.${sp.status}`,
            )}
          />
          <span class="progress">
            {sp.progress.done} / {sp.progress.total}
            <span class="meter">
              <i style={{ width: `${pct}%` }} />
            </span>
          </span>
          <Tools
            lead={
              href && (
                <a
                  class="tool"
                  href={href}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={t("openOnGitHub")}
                >
                  <Icon name="ext" />#{sp.number}
                </a>
              )
            }
          />
        </div>
        <div class="counts">
          {counts
            .filter((key) => sp.counts[key])
            .map((key) => (
              <StatusToken
                status={key.replace("_", "-")}
                label={`${t(`task.${key.replace("_", "-")}`)} ${sp.counts[key]}`}
              />
            ))}
        </div>
        {sp.waiting.length > 0 && (
          <div class="ask" role="status">
            <StatusToken status="waiting-user" label={t("task.waiting-user")} />
            {sp.waiting.map((w) => (
              <button type="button" onClick={() => setSelected(w.id)}>
                {w.title}
              </button>
            ))}
          </div>
        )}
      </header>
      <section class="panel" aria-label={t("tickets")}>
        <div class="flow-head">
          <h2 class="label">{t("tickets")}</h2>
          <button
            class="tool"
            type="button"
            aria-pressed={showDone}
            onClick={() => setShowDone(!showDone)}
          >
            <Icon name="done" />
            {t("showDone")}
          </button>
        </div>
        {shown.length ? (
          <Graph
            detail={detail}
            tasks={shown}
            selected={selected}
            select={setSelected}
          />
        ) : (
          <div class="muted">{t("allTicketsDone")}</div>
        )}
      </section>
      <div class="lower">
        <TaskRows
          tasks={detail.tasks}
          selected={selected}
          select={setSelected}
          now={now}
          ownerLabel={(owner) => ticketLaneName(detail, owner, t)}
        />
        <aside class="panel side">
          <div class="side-head">
            <h2>{task?.title || t("ticket")}</h2>
            {ticketHref && (
              <a
                class="tool"
                href={ticketHref}
                target="_blank"
                rel="noopener noreferrer"
                title={t("openOnGitHub")}
              >
                <Icon name="ext" />
                {task?.id}
              </a>
            )}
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
          {task && ticket ? (
            <div class="side-body">
              <dl class="facts">
                <dt>{t("fact.status")}</dt>
                <dd>
                  <StatusToken
                    status={task.status}
                    label={t(`task.${task.status}`)}
                  />
                </dd>
                {task.verdict && (
                  <>
                    <dt>{t("fact.verdict")}</dt>
                    <dd>{t(`verdict.${task.verdict}`)}</dd>
                  </>
                )}
                {ticket.cycle > 0 && (
                  <>
                    <dt>{t("fact.cycle")}</dt>
                    <dd>{ticket.cycle}</dd>
                  </>
                )}
                {ticket.labels.length > 0 && (
                  <>
                    <dt>{t("fact.labels")}</dt>
                    <dd>
                      {ticket.labels.map((label) => (
                        <span class="chip">{label}</span>
                      ))}
                    </dd>
                  </>
                )}
                <dt>{t("fact.assignees")}</dt>
                <dd>{ticket.assignees.join(", ") || "—"}</dd>
                {ticket.group && (
                  <>
                    <dt>{t("fact.group")}</dt>
                    <dd>{ticket.group}</dd>
                  </>
                )}
                {ticket.children && (
                  <>
                    <dt>{t("fact.children")}</dt>
                    <dd>
                      {ticket.children.done} / {ticket.children.total}
                    </dd>
                  </>
                )}
                {ticket.blocked_by.length > 0 && (
                  <>
                    <dt>{t("fact.blockedBy")}</dt>
                    <dd>
                      {ticket.blocked_by.map((item) => item.id).join(", ")}
                    </dd>
                  </>
                )}
                {ticket.prs.length > 0 && (
                  <>
                    <dt>{t("fact.prs")}</dt>
                    <dd>
                      {ticket.prs
                        .map((p) => `#${p.number} ${p.state}`)
                        .join(", ")}
                    </dd>
                  </>
                )}
              </dl>
              {ticket.markers.length > 0 && (
                <>
                  <h3 class="label">{t("timeline")}</h3>
                  <ol class="timeline">
                    {ticket.markers.map((m) => (
                      <li>
                        <span class="at">{clock(m.at)}</span>
                        <span>
                          {t(`marker.${m.kind}`)} {m.agent || m.role || ""}
                        </span>
                        <span>
                          {m.verdict
                            ? t(`verdict.${m.verdict}`)
                            : m.commit || m.stage || ""}
                        </span>
                      </li>
                    ))}
                  </ol>
                </>
              )}
            </div>
          ) : (
            <div class="muted">{t("selectTicket")}</div>
          )}
        </aside>
      </div>
    </>
  );
}
export function WaitingView({ title }: { title: string }) {
  return (
    <div class="panel waiting" role="status">
      <div>
        <Icon name="clock" />
        <p>{title}</p>
        <p class="muted">{useT()("waitingSub")}</p>
      </div>
    </div>
  );
}
