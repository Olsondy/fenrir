import type { RunEvent, TokenUsage, UsageCost } from "./schema.js";

/** Usage that adds up across attempts: token counts and cost, not context. */
export type RunUsage = Omit<TokenUsage, "context_used" | "context_size">;

const COUNTS = [
  "input_tokens",
  "cached_input_tokens",
  "output_tokens",
  "reasoning_tokens",
] as const;

export interface AttemptUsage {
  /** The model the agent's stream named last. */
  model?: string;
  /** The latest cumulative usage record. */
  usage?: TokenUsage;
}

export function attemptKey(agent: string, attempt: number): string {
  return `${agent}#${attempt}`;
}

/** Stream-reported model and latest usage per attempt (`agent#attempt`). */
export function attemptUsage(
  events: readonly RunEvent[],
): Map<string, AttemptUsage> {
  const byAttempt = new Map<string, AttemptUsage>();
  for (const event of events) {
    if (event.type !== "agent.model" && event.type !== "agent.usage") continue;
    const key = attemptKey(event.agent, event.attempt);
    const current = byAttempt.get(key) ?? {};
    byAttempt.set(
      key,
      event.type === "agent.model"
        ? { ...current, model: event.model }
        : { ...current, usage: event.usage },
    );
  }
  return byAttempt;
}

function sumCost(costs: readonly UsageCost[]): UsageCost | undefined {
  const [first] = costs;
  if (!first || costs.some((cost) => cost.currency !== first.currency)) {
    return undefined;
  }
  return {
    amount: costs.reduce((total, cost) => total + cost.amount, 0),
    currency: first.currency,
  };
}

/**
 * Adds usages field by field. A count is present when any usage reports it;
 * cost only when every reported cost has one currency. Null when nothing adds up.
 */
export function sumUsage(usages: readonly TokenUsage[]): RunUsage | null {
  const total: RunUsage = {};
  for (const field of COUNTS) {
    const values = usages.flatMap((usage) =>
      usage[field] === undefined ? [] : [usage[field]],
    );
    if (values.length > 0) {
      total[field] = values.reduce((sum, value) => sum + value, 0);
    }
  }
  const cost = sumCost(
    usages.flatMap((usage) => (usage.cost ? [usage.cost] : [])),
  );
  if (cost) total.cost = cost;
  return Object.keys(total).length > 0 ? total : null;
}

/**
 * What a resumed attempt's vendor session already counted: the sum of the
 * agent's earlier attempts' latest usage since this vendor session began.
 */
export function usageBaseline(
  events: readonly RunEvent[],
  agent: string,
  attempt: number,
): TokenUsage | undefined {
  const sessionStart = events.reduce(
    (start, event) =>
      event.type === "agent.dispatched" &&
      event.agent === agent &&
      event.attempt <= attempt &&
      event.new_session !== undefined
        ? Math.max(start, event.attempt)
        : start,
    1,
  );
  const earlier = [...attemptUsage(events)].flatMap(([key, entry]) => {
    for (let previous = sessionStart; previous < attempt; previous += 1) {
      if (key === attemptKey(agent, previous) && entry.usage) {
        return [entry.usage];
      }
    }
    return [];
  });
  return sumUsage(earlier) ?? undefined;
}

/** Tokens and cost of a managed host, added over its turns; undefined without any. */
export function hostUsage(events: readonly RunEvent[]): RunUsage | undefined {
  return (
    sumUsage(
      events.flatMap((event) =>
        event.type === "host.turn_ended" && event.usage ? [event.usage] : [],
      ),
    ) ?? undefined
  );
}

/** Only this vendor session's turns belong in its cumulative-usage baseline. */
export function hostSessionUsage(
  events: readonly RunEvent[],
): RunUsage | undefined {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event?.type === "host.turn_started" && event.fresh === true)
      return hostUsage(events.slice(index));
  }
  return hostUsage(events);
}
