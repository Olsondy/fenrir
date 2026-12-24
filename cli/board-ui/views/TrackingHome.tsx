import { useState } from "preact/hooks";
import type {
  BoardOverview,
  TrackingCard as Card,
  TrackingColumn,
} from "../../src/board/types.js";
import { Tools } from "../components/chrome.js";
import { StatusToken } from "../components/common.js";
import { ModelsButton } from "../components/RoleModels.js";
import { usagePair } from "../lib/format.js";
import { useT } from "../lib/i18n.js";
import { modelAndEffort } from "../lib/role-models.js";
import {
  cardStatus,
  cardTarget,
  doneCards,
  hostLine,
  waitingKey,
} from "../lib/tracking.js";

const columns: TrackingColumn[] = [
  "todo",
  "plan",
  "build",
  "review",
  "ship",
  "done",
];
function Meter({ done, total }: { done: number; total: number }) {
  return (
    <span class="kmeter">
      <i
        style={{ width: `${total ? Math.round((done / total) * 100) : 0}%` }}
      />
    </span>
  );
}
function TrackingCard({ card }: { card: Card }) {
  const t = useT(),
    run = card.run,
    lane = run?.latest_lane,
    href = cardTarget(card);
  const usage = run?.usage,
    hasUsage =
      usage &&
      (usage.input_tokens !== undefined || usage.output_tokens !== undefined);
  const content = (
    <>
      <div class="krow">
        <span class={`knum${card.issues.length ? "" : " run"}`}>
          {card.issues.length
            ? card.issues.map((i) => `#${i.number}`).join(" · ")
            : t("runBadge")}
        </span>
        {card.waiting ? (
          <StatusToken status="waiting-user" label={t(waitingKey(card))} />
        ) : run?.status === "active" ? (
          <StatusToken status="running" label={t("run.active")} />
        ) : null}
      </div>
      <div class="ktitle">{card.title}</div>
      {run && (
        <div class="krun">
          <span class="mono">{run.id}</span> ·{" "}
          {run.phase ? t(`phase.${run.phase}`) : "—"}
          {run.counts.total > 0 && (
            <>
              <Meter done={run.counts.done} total={run.counts.total} />
              <span class="mono">
                {run.counts.done}/{run.counts.total}
              </span>
            </>
          )}
        </div>
      )}
      {run?.host && (
        <div class={`khost${run.host.state === "working" ? " live" : ""}`}>
          {run.host.state === "working" && <span class="pulse" />}
          {hostLine(run.host, t)}
        </div>
      )}
      {lane && (
        <div
          class={`kagent${lane.status === "running" || lane.status === "starting" ? " live" : ""}`}
        >
          {(lane.status === "running" || lane.status === "starting") && (
            <span class="pulse" />
          )}
          <b>{lane.role}</b>
          <span class="model">
            {[lane.kind, modelAndEffort(lane.model, lane.effort)]
              .filter(Boolean)
              .join(" · ")}
          </span>
          {hasUsage && (
            <span class="tk mono" title={t("usageTitle")}>
              {usagePair(usage)}
            </span>
          )}
        </div>
      )}
      {!run && card.spec && (
        <Meter
          done={card.spec.progress.done}
          total={card.spec.progress.total}
        />
      )}
      {run && card.spec && (
        <a
          class="ksub"
          href={`#spec=${card.spec.number}`}
          onClick={(e) => e.stopPropagation()}
        >
          {card.issues.some((i) => i.number === card.spec?.number)
            ? t("subGraph")
            : `#${card.spec.number} · ${t("subGraph")}`}
        </a>
      )}
    </>
  );
  const cls = `kcard s-${cardStatus(card)}${card.waiting ? " wait" : ""}`;
  if (run || card.spec)
    return (
      // biome-ignore lint/a11y/useSemanticElements: This link contains a separate nested spec link.
      <div
        class={cls}
        role="link"
        tabIndex={0}
        onClick={() => {
          if (href) location.hash = href;
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && e.target === e.currentTarget && href)
            location.hash = href;
        }}
      >
        {content}
      </div>
    );
  return href ? (
    <a class={cls} href={href} target="_blank" rel="noopener noreferrer">
      {content}
    </a>
  ) : (
    <div class={cls}>{content}</div>
  );
}
export function TrackingHome({
  overview,
  openModels,
}: {
  overview: BoardOverview;
  openModels: () => void;
}) {
  const t = useT(),
    [expanded, setExpanded] = useState(false),
    { counts } = overview.tracking;
  return (
    <>
      <header class="panel top">
        <div class="top-row">
          <h1>{t("tracking")}</h1>
          <span class="kstat">
            <b>{counts.todo}</b> {t("count.todo")}
          </span>
          <span class="kstat">
            <b>{counts.in_progress}</b> {t("count.progress")}
          </span>
          {counts.waiting > 0 && (
            <span class="kstat wait">
              <b>{counts.waiting}</b> {t("count.waiting")}
            </span>
          )}
          <span class="kstat">
            <b>{counts.done}</b> {t("count.done")}
          </span>
          <Tools lead={<ModelsButton onOpen={openModels} />} />
        </div>
      </header>
      <section class="kanban" aria-label={t("tracking")}>
        {columns.map((col) => {
          const cards = overview.tracking.columns[col],
            shown = col === "done" ? doneCards(cards, expanded) : cards,
            blocked =
              col === "todo" &&
              !["ok", "error"].includes(overview.tracker.state),
            state = overview.tracker.state;
          return (
            <div class={`kcol k-${col}`} key={col}>
              <div class="khead">
                <span>{t(`col.${col}`)}</span>
                {col === "todo" && (
                  <span class="kgh" title={t("todoHintTitle")}>
                    {t("todoHint")}
                  </span>
                )}
                <span class="kn">{cards.length}</span>
              </div>
              <div class="kbody">
                {col === "todo" && state === "error" && (
                  <div class="tracker off">
                    {overview.tracker.error
                      ? t(
                          `msg.${overview.tracker.error.code}`,
                          overview.tracker.error.vars,
                        )
                      : t("tracker.error")}{" "}
                    · {t("fix.error")}
                  </div>
                )}
                {blocked ? (
                  <div class="tracker off">
                    {t(`tracker.${state}`)}
                    {state !== "loading" && <> · {t(`fix.${state}`)}</>}
                  </div>
                ) : (
                  <>
                    {shown.map((card) => (
                      <TrackingCard key={card.key} card={card} />
                    ))}
                    {cards.length === 0 && <div class="kempty">—</div>}
                    {col === "done" && cards.length > 6 && (
                      <button
                        type="button"
                        class="kmore"
                        onClick={() => setExpanded(!expanded)}
                      >
                        {expanded
                          ? t("lessDone")
                          : t("moreDone", { n: cards.length - 6 })}
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>
          );
        })}
      </section>
    </>
  );
}
