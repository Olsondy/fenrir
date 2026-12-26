import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type {
  BoardOverview,
  TrackingCard as Card,
  SubTicketSummary,
  TrackingColumn,
} from "../../src/board/types.js";
import { Tools } from "../components/chrome.js";
import { Icon, Meter, StatusToken, Who } from "../components/common.js";
import { Labels } from "../components/Labels.js";
import { SettingsButton } from "../components/Settings.js";
import { isLiveLane } from "../lib/dock.js";
import { usagePair } from "../lib/format.js";
import { type Translate, useT } from "../lib/i18n.js";
import { modelAndEffort } from "../lib/role-models.js";
import {
  cardLane,
  cardStatus,
  cardTarget,
  describeSub,
  doneCards,
  hostCost,
  placeTip,
  subBlockedBy,
  subLines,
  subNumber,
  subStrip,
  subTarget,
  subTitle,
  subWaitsFor,
  subWorker,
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
/** The element under the pointer or with the keyboard focus that the tooltip is about. */
interface Tip {
  card: string;
  /** The sub-ticket; null for the cell with the folded ones. */
  sub: string | null;
  from: "cell" | "line";
  element: HTMLElement;
}
type SetTip = (change: (tip: Tip | null) => Tip | null) => void;

function foldLabel(card: Card, open: boolean, t: Translate): string {
  const done = subStrip(card.sub_tickets, open).folded;
  return open
    ? t("subCollapse", { done })
    : t("subExpand", { done, n: card.sub_tickets.length });
}
/** The strip of cells, which are links to the sub-tickets, and the list of those still open. */
function SubTickets({
  card,
  open,
  toggle,
  tip,
  setTip,
}: {
  card: Card;
  open: boolean;
  toggle: () => void;
  tip: Tip | null;
  setTip: SetTip;
}) {
  const t = useT(),
    subs = card.sub_tickets,
    strip = subStrip(subs, open),
    lines = subLines(subs, open),
    about = subs.find((sub) => sub.id === tip?.sub),
    waited = new Set(about ? subWaitsFor(subs, about) : []);
  const tipFor = (sub: string | null, from: Tip["from"]) => {
    const show = (event: { currentTarget: HTMLElement }) => {
        const element = event.currentTarget;
        setTip(() => ({ card: card.key, sub, from, element }));
      },
      hide = (event: { currentTarget: HTMLElement }) => {
        const element = event.currentTarget;
        setTip((now) => (now?.element === element ? null : now));
      };
    return {
      onMouseEnter: show,
      onMouseLeave: hide,
      onFocus: (event: { currentTarget: HTMLElement }) => {
        if (event.currentTarget.matches(":focus-visible")) show(event);
      },
      onBlur: hide,
    };
  };
  const link = (sub: SubTicketSummary, from: Tip["from"]) => {
    const { head, detail } = describeSub(subs, sub, t);
    return {
      href: subTarget(card, sub),
      "aria-label": `${head}${t("clauseSep")}${detail}`,
      // The card around the link opens its own page.
      onClick: (event: Event) => event.stopPropagation(),
      ...tipFor(sub.id, from),
    };
  };
  const state = (sub: SubTicketSummary) =>
    `c-${sub.status}${subBlockedBy(subs, sub) ? " blocked" : ""}`;
  return (
    <div class="ksubs">
      {/* biome-ignore lint/a11y/useSemanticElements: A fieldset is for form controls; these are links. */}
      <div class="kcells" role="group" aria-label={t("subTickets")}>
        {strip.folded > 0 && (
          <button
            key="fold"
            type="button"
            class="kcell c-done fold"
            aria-expanded={open}
            aria-label={foldLabel(card, open, t)}
            onClick={(event) => {
              event.stopPropagation();
              toggle();
            }}
            {...tipFor(null, "cell")}
          >
            <span class="ki">
              <Icon name="done" />
            </span>
            {strip.folded}
            <span class="ki chev">
              <Icon name="chev" />
            </span>
          </button>
        )}
        {strip.shown.map((sub) => (
          <a
            key={`sub:${sub.id}`}
            class={`kcell ${state(sub)}${waited.has(sub) ? " dep" : ""}`}
            {...link(sub, "cell")}
          >
            <span class="ki">
              <Icon name={sub.status} />
            </span>
            {subNumber(subs, sub)}
          </a>
        ))}
      </div>
      {lines.length > 0 && (
        <div class="klines">
          {lines.map((sub) => {
            const waits = subWaitsFor(subs, sub),
              first = subBlockedBy(subs, sub) ?? waits[0],
              { lane } = sub;
            return (
              <a
                key={sub.id}
                class={`kline ${state(sub)}${tip?.from === "cell" && about === sub ? " peer" : ""}`}
                {...link(sub, "line")}
              >
                <span class="km">
                  <span class="ki">
                    <Icon name={sub.status} />
                  </span>
                  <b>{subNumber(subs, sub)}</b>
                  <span class="t">{subTitle(subs, sub)}</span>
                  {first && (
                    <span class="kdep">
                      ←{subNumber(subs, first)}
                      {waits.length > 1 && `+${waits.length - 1}`}
                    </span>
                  )}
                </span>
                {lane &&
                  (sub.status === "running" || sub.status === "rework") && (
                    <span class="kw">{subWorker(lane)}</span>
                  )}
              </a>
            );
          })}
        </div>
      )}
    </div>
  );
}
/**
 * The tooltip of a sub-ticket. It is not inside the card: the card's transform on hover would
 * move a fixed element, and the board's scroll area would cut it off.
 */
function SubTip({
  tip,
  card,
  open,
  setTip,
}: {
  tip: Tip;
  card: Card | undefined;
  open: boolean;
  setTip: SetTip;
}) {
  const t = useT(),
    box = useRef<HTMLDivElement>(null),
    sub = card?.sub_tickets.find((item) => item.id === tip.sub);
  const place = () => {
    const node = box.current;
    if (!node) return;
    // A live update can take the element away without a mouse or focus event.
    if (!tip.element.isConnected) {
      setTip((now) => (now === tip ? null : now));
      return;
    }
    const area = tip.element.closest(".ksubs") ?? tip.element,
      at = placeTip(
        tip.element.getBoundingClientRect(),
        area.getBoundingClientRect(),
        { width: node.offsetWidth, height: node.offsetHeight },
        {
          width: document.documentElement.clientWidth,
          height: document.documentElement.clientHeight,
        },
      );
    node.style.left = `${at.left}px`;
    node.style.top = `${at.top}px`;
  };
  // After every render: an update of the board can move the card.
  useLayoutEffect(place);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setTip(() => null);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("scroll", place, true);
    addEventListener("resize", place);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("scroll", place, true);
      removeEventListener("resize", place);
    };
  }, [tip]);
  if (!card || (tip.sub !== null && !sub)) return null;
  const text = sub
    ? describeSub(card.sub_tickets, sub, t)
    : { head: foldLabel(card, open, t), detail: "" };
  return (
    <div class="ktip" aria-hidden="true" ref={box}>
      {text.head}
      {text.detail && <span>{text.detail}</span>}
    </div>
  );
}
function TrackingCard({
  card,
  subsOpen,
  toggleSubs,
  tip,
  setTip,
}: {
  card: Card;
  subsOpen: boolean;
  toggleSubs: () => void;
  tip: Tip | null;
  setTip: SetTip;
}) {
  const t = useT(),
    run = card.run,
    lane = cardLane(card),
    live = lane !== null && isLiveLane(lane),
    hasSubs = card.sub_tickets.length > 0,
    busy = run?.host?.state === "working" || run?.host?.state === "preparing",
    cost = run?.host ? hostCost(run.host) : null,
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
      <Labels labels={card.labels} />
      {run && (
        <div class={`krun${hasSubs ? " one" : ""}`}>
          <span class="mono" title={hasSubs ? run.id : undefined}>
            {run.id}
          </span>
          {run.phase && (
            <span class="kphase">
              {t(`phase.${run.phase}`)}
              {!hasSubs && run.counts.total > 0 && (
                <span class="mono">
                  {" "}
                  · {run.counts.done}/{run.counts.total}
                </span>
              )}
            </span>
          )}
          {/* Only the costlier level is marked; lite is the usual one. */}
          {run.level === "full" && <span class="level">{t("level.full")}</span>}
        </div>
      )}
      {hasSubs && (
        <SubTickets
          card={card}
          open={subsOpen}
          toggle={toggleSubs}
          tip={tip}
          setTip={setTip}
        />
      )}
      {run?.host && (
        <div class={`khost${busy ? " live" : ""}`}>
          {busy && <span class="pulse" />}
          <span class={`h-${run.host.state}`}>
            {t(`host.${run.host.state}`)}
          </span>
          {cost && (
            <span class="kcost money" title={t("estimatedCostTitle")}>
              {t("estimatedCost", { cost })}
            </span>
          )}
        </div>
      )}
      {lane && (
        <div class={`kagent${live ? " live" : ""}`}>
          {live && <span class="pulse" />}
          <Who name={lane.role} />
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
      {!run && !hasSubs && card.spec && (
        <Meter
          done={card.spec.progress.done}
          total={card.spec.progress.total}
        />
      )}
      {run && !hasSubs && card.spec && (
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
  openSettings,
}: {
  overview: BoardOverview;
  openSettings: () => void;
}) {
  const t = useT(),
    [expanded, setExpanded] = useState(false),
    // Kept here, by card key: a card that moves to another column is built anew.
    [openSubs, setOpenSubs] = useState<ReadonlySet<string>>(new Set()),
    [tip, setTip] = useState<Tip | null>(null),
    { counts } = overview.tracking;
  const toggleSubs = (key: string) =>
    setOpenSubs((now) => {
      const next = new Set(now);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  return (
    <>
      <header class="panel top">
        <div class="top-row">
          <h1>{t("tracking")}</h1>
          <span class="kstat todo">
            <b>{counts.todo}</b> {t("count.todo")}
          </span>
          <span class="kstat run">
            <b>{counts.in_progress}</b> {t("count.progress")}
          </span>
          {counts.waiting > 0 && (
            <span class="kstat wait">
              <b>{counts.waiting}</b> {t("count.waiting")}
            </span>
          )}
          <span class="kstat done">
            <b>{counts.done}</b> {t("count.done")}
          </span>
          <Tools>
            <SettingsButton onOpen={openSettings} />
          </Tools>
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
            <div
              class={`kcol k-${col}${cards.length ? "" : " none"}`}
              key={col}
            >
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
                      <TrackingCard
                        key={card.key}
                        card={card}
                        subsOpen={openSubs.has(card.key)}
                        toggleSubs={() => toggleSubs(card.key)}
                        tip={tip?.card === card.key ? tip : null}
                        setTip={setTip}
                      />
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
      {tip && (
        <SubTip
          tip={tip}
          card={Object.values(overview.tracking.columns)
            .flat()
            .find((card) => card.key === tip.card)}
          open={openSubs.has(tip.card)}
          setTip={setTip}
        />
      )}
    </>
  );
}
