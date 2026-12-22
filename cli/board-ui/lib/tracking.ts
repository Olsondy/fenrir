import type {
  BoardOverview,
  ManagedHost,
  RunStatus,
  TrackingCard,
} from "../../src/board/types.js";
import { githubUrl, money } from "./format.js";
import type { Translate } from "./i18n.js";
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
/** The managed host's state on a card, with its cost once one is reported. */
export function hostLine(host: ManagedHost, t: Translate): string {
  const state = t(`host.${host.state}`);
  return host.usage?.cost ? `${state} · ${money(host.usage.cost)}` : state;
}
export function doneCards<T>(cards: T[], expanded: boolean): T[] {
  return expanded ? cards : cards.slice(0, 6);
}

export function runHeading(
  overview: BoardOverview,
  runId: string,
  summaryTitle: string | null = null,
): { title: string; numbers: number[] } {
  const card = Object.values(overview.tracking.columns)
    .flat()
    .find((item) => item.key === `run:${runId}`);
  return card
    ? { title: card.title, numbers: card.issues.map((issue) => issue.number) }
    : { title: summaryTitle || runId, numbers: [] };
}
