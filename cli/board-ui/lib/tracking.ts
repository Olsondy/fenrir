import type {
  BoardOverview,
  ManagedHost,
  RunDetail,
  RunLaneSummary,
  RunStatus,
  SubTicketSummary,
  TrackingCard,
} from "../../src/board/types.js";
import { isLiveLane } from "./dock.js";
import { githubUrl, money } from "./format.js";
import type { Translate } from "./i18n.js";
import { modelAndEffort } from "./role-models.js";
import { routeHash } from "./router.js";
export function runStatusKey(status: RunStatus): string {
  return status === "active" ? "running" : status;
}
export function cardStatus(card: TrackingCard): string {
  return card.run
    ? runStatusKey(card.run.status)
    : (card.spec?.state ?? card.issues[0]?.state) === "closed"
      ? "done"
      : "planned";
}
export function cardTarget(card: TrackingCard): string | null {
  return card.run
    ? `#run=${encodeURIComponent(card.run.id)}`
    : card.spec
      ? `#spec=${card.spec.number}`
      : githubUrl(card.issues[0]?.url);
}
export function waitingKey(card: TrackingCard): string {
  return card.run?.phase === "signoff" ? "waitConfirm" : "waitAct";
}
/** The managed host's own cost, once one is reported. */
export function hostCost(host: ManagedHost): string | null {
  return host.usage?.cost ? money(host.usage.cost) : null;
}
/**
 * What the whole run cost, once anyone reported a cost. Not every vendor does: with an agent that
 * reported usage without a cost, the amount is only a lower bound.
 */
export function runCost(
  detail: RunDetail,
): { amount: string; partial: boolean } | null {
  const { usage, host } = detail.summary;
  if (!usage?.cost) return null;
  return {
    amount: money(usage.cost),
    partial: [...detail.lanes, ...(host ? [host] : [])].some(
      (item) => item.usage && !item.usage.cost,
    ),
  };
}
const labelGap = 4;
/** Room for "+9". */
const labelRest = 28;
/** How many labels of these widths fit in one line; the first one always shows, cut off if need be. */
export function fitLabels(widths: number[], room: number): number {
  let used = 0;
  for (const [i, width] of widths.entries()) {
    used += width + (i ? labelGap : 0);
    const rest = i < widths.length - 1 ? labelGap + labelRest : 0;
    if (used + rest > room) return Math.max(1, i);
  }
  return widths.length;
}
export function doneCards<T>(cards: T[], expanded: boolean): T[] {
  return expanded ? cards : cards.slice(0, 6);
}

export function runHeading(
  overview: BoardOverview,
  runId: string,
  summaryTitle: string | null = null,
  requirementTitle: string | null = null,
): { title: string; numbers: number[] } {
  const card = Object.values(overview.tracking.columns)
    .flat()
    .find((item) => item.key === `run:${runId}`);
  return card
    ? { title: card.title, numbers: card.issues.map((issue) => issue.number) }
    : { title: summaryTitle || requirementTitle || runId, numbers: [] };
}

// ---------- sub-tickets on a card ----------

/** With more sub-tickets, the done ones fold into one cell and the list shows only a few. */
const foldOver = 6;
const maxLines = 4;
const lineOrder = ["failed", "waiting-user", "rework", "running"];

function settled(sub: SubTicketSummary): boolean {
  return sub.status === "done" || sub.status === "dropped";
}
/** The issue number, else the position in the list. */
export function subNumber(
  subs: SubTicketSummary[],
  sub: SubTicketSummary,
): string {
  return String(sub.number ?? subs.indexOf(sub) + 1);
}
function subLabel(subs: SubTicketSummary[], sub: SubTicketSummary): string {
  return `${sub.number === null ? "" : "#"}${subNumber(subs, sub)}`;
}
/** The open sub-tickets that one which has not started waits for. */
export function subWaitsFor(
  subs: SubTicketSummary[],
  sub: SubTicketSummary,
): SubTicketSummary[] {
  if (sub.status !== "planned" && sub.status !== "ready") return [];
  return sub.after.flatMap((id) =>
    subs.filter((other) => other.id === id && !settled(other)),
  );
}
/** The failed sub-ticket that keeps this one from starting. */
export function subBlockedBy(
  subs: SubTicketSummary[],
  sub: SubTicketSummary,
): SubTicketSummary | undefined {
  return subWaitsFor(subs, sub).find((other) => other.status === "failed");
}
/** Siblings often share a beginning such as "Import part 2: ", which would fill the whole line. */
export function subTitle(
  subs: SubTicketSummary[],
  sub: SubTicketSummary,
): string {
  const start = (title: string) => /^([^:]+):\s+(?=\S)/.exec(title),
    beginnings = new Set(
      subs.map(({ title }) => start(title)?.[1]?.replace(/\d+/g, "#")),
    );
  return subs.length > 1 && beginnings.size === 1 && !beginnings.has(undefined)
    ? sub.title.slice(start(sub.title)?.[0].length ?? 0)
    : sub.title;
}
/** The strip: how many done sub-tickets fold into one cell (0: no folding), and the other cells. */
export function subStrip(
  subs: SubTicketSummary[],
  open: boolean,
): { folded: number; shown: SubTicketSummary[] } {
  const done = subs.filter((sub) => sub.status === "done").length,
    folded = subs.length > foldOver && done > 1 ? done : 0;
  return {
    folded,
    shown: folded && !open ? subs.filter((sub) => sub.status !== "done") : subs,
  };
}
/** The list: every sub-ticket in order; with many, those that need attention or move, until opened. */
export function subLines(
  subs: SubTicketSummary[],
  open: boolean,
): SubTicketSummary[] {
  if (subs.every(settled)) return [];
  if (subs.length <= foldOver || open) return subs;
  const rank = (sub: SubTicketSummary) =>
    subBlockedBy(subs, sub) ? lineOrder.length : lineOrder.indexOf(sub.status);
  return subs
    .filter((sub) => rank(sub) >= 0)
    .sort((a, b) => rank(a) - rank(b))
    .slice(0, maxLines);
}
/** Role, agent and model; "codex/example" next to "codex" says it twice and pushes the model out. */
export function subWorker(lane: RunLaneSummary): string {
  const prefix = `${lane.kind}/`,
    model = lane.model?.startsWith(prefix)
      ? lane.model.slice(prefix.length)
      : lane.model;
  return [lane.role, lane.kind, model].filter(Boolean).join(" · ");
}
/** Number and title, then the status and what it waits for or who works on it. */
export function describeSub(
  subs: SubTicketSummary[],
  sub: SubTicketSummary,
  t: Translate,
): { head: string; detail: string } {
  const waits = subWaitsFor(subs, sub).map((other) => {
      const ticket = subLabel(subs, other);
      return other.status === "failed" ? t("subFailed", { ticket }) : ticket;
    }),
    lane = settled(sub) ? null : sub.lane;
  return {
    head: `${subLabel(subs, sub)} ${sub.title}`,
    detail: [
      t(`task.${sub.status}`),
      waits.length > 0 && t("subWaits", { list: waits.join(t("listSep")) }),
      lane?.role,
      lane?.kind,
      lane && modelAndEffort(lane.model, lane.effort),
    ]
      .filter(Boolean)
      .join(" · "),
  };
}
/** The page of the card's run or spec with the sub-ticket selected. */
export function subTarget(card: TrackingCard, sub: SubTicketSummary): string {
  return card.run
    ? routeHash({ kind: "run", id: card.run.id, task: sub.id })
    : card.spec
      ? routeHash({ kind: "spec", number: card.spec.number, task: sub.id })
      : "";
}
/** The card's agent line; with sub-tickets only a live agent that works on none of them. */
export function cardLane(card: TrackingCard): RunLaneSummary | null {
  const lane = card.run?.latest_lane ?? null;
  if (!lane || card.sub_tickets.length === 0) return lane;
  return isLiveLane(lane) &&
    !card.sub_tickets.some((sub) => sub.lane && isLiveLane(sub.lane))
    ? lane
    : null;
}

interface Box {
  left: number;
  top: number;
  bottom: number;
}
/**
 * Where a tooltip goes in the window: below the whole area, so that it covers none of the cells it
 * talks about, else above it. An area too tall for both gets it next to the element itself.
 */
export function placeTip(
  element: Box,
  area: Box,
  tip: { width: number; height: number },
  view: { width: number; height: number },
): { left: number; top: number } {
  const gap = 8,
    last = view.height - tip.height - gap,
    top = [area, element]
      .flatMap((box) => [box.bottom + gap, box.top - tip.height - gap])
      .find((y) => y >= gap && y <= last);
  return {
    left: Math.max(gap, Math.min(element.left, view.width - tip.width - 12)),
    top: top ?? Math.max(gap, last),
  };
}
