import type { NewEvent, Reply, TokenUsage } from "./schema.js";

/** Usage records per attempt are at most this frequent; the last one is always written. */
export const USAGE_INTERVAL_MS = 5000;

export interface RecorderOptions {
  usageIntervalMs?: number;
}

export interface AttemptId {
  agent: string;
  attempt: number;
}

/**
 * Lifecycle and activity events of one agent attempt, as the monitor sees
 * them. Whatever order callers report things in, the log gets
 * `agent.started`, then at most one `agent.session`, then activity, then one
 * `agent.exited`. An attempt that never started gets no start record.
 *
 * Writes run in order. A failed write never throws here: the event log is for
 * observation, and `drain()` returns the first failure for the caller to note.
 *
 * Usage snapshots are cumulative, so only the latest matters: repeats are
 * dropped, records are at most one per interval, and the last pending one is
 * written before `agent.exited`.
 */
export function attemptRecorder(
  id: AttemptId,
  write: (event: NewEvent) => Promise<void>,
  options: RecorderOptions = {},
) {
  const interval = options.usageIntervalMs ?? USAGE_INTERVAL_MS;
  let phase: "pending" | "started" | "exited" = "pending";
  let queue = Promise.resolve();
  let failure: string | undefined;
  let session: string | undefined;
  let sessionRecorded = false;
  let held: NewEvent[] = [];
  let lastModel: string | undefined;
  let pendingUsage: TokenUsage | undefined;
  let writtenUsage: string | undefined;
  let usageAt = Number.NEGATIVE_INFINITY;
  let usageTimer: ReturnType<typeof setTimeout> | undefined;

  const append = (event: NewEvent) => {
    queue = queue.then(() =>
      write(event).catch((error: unknown) => {
        failure ??= error instanceof Error ? error.message : String(error);
      }),
    );
  };
  const recordSession = () => {
    if (session === undefined || sessionRecorded) return;
    sessionRecorded = true;
    append({
      source: "cli",
      type: "agent.session",
      ...id,
      session_id: session,
    });
  };
  const flushUsage = () => {
    if (usageTimer !== undefined) clearTimeout(usageTimer);
    usageTimer = undefined;
    if (phase !== "started" || pendingUsage === undefined) return;
    const usage = pendingUsage;
    pendingUsage = undefined;
    const key = JSON.stringify(usage);
    if (key === writtenUsage) return;
    writtenUsage = key;
    usageAt = Date.now();
    append({ source: "agent", type: "agent.usage", ...id, usage });
  };
  const scheduleUsage = () => {
    if (phase !== "started" || usageTimer !== undefined) return;
    const wait = usageAt + interval - Date.now();
    if (wait <= 0) {
      flushUsage();
      return;
    }
    usageTimer = setTimeout(flushUsage, wait);
    // A pending usage record must not keep the monitor alive.
    usageTimer.unref?.();
  };
  const release = () => {
    for (const event of held) append(event);
    held = [];
    scheduleUsage();
  };

  return {
    id,
    /** Agent activity; held until the start record is written. */
    activity(event: NewEvent) {
      if (phase === "pending") held.push(event);
      else if (phase === "started") append(event);
    },
    /** The model the stream names; recorded when it changes, held like activity. */
    model(model: string) {
      if (phase === "exited" || model === lastModel) return;
      lastModel = model;
      const event: NewEvent = {
        source: "agent",
        type: "agent.model",
        ...id,
        model,
      };
      if (phase === "pending") held.push(event);
      else append(event);
    },
    /** The attempt's cumulative usage so far; written throttled, the last one before exit. */
    usage(usage: TokenUsage) {
      if (phase === "exited") return;
      pendingUsage = usage;
      scheduleUsage();
    },
    /** The session id, whenever it is first known; recorded once. */
    session(sessionId: string) {
      session ??= sessionId;
      if (phase === "started") recordSession();
    },
    started(pid: number | null) {
      if (phase !== "pending") return;
      phase = "started";
      append({ source: "cli", type: "agent.started", ...id, pid });
      recordSession();
      release();
    },
    exited(
      status: "succeeded" | "failed",
      exitCode: number | null,
      reply?: Reply,
    ) {
      if (phase === "exited") return;
      if (phase === "started") {
        release();
        flushUsage();
      }
      if (usageTimer !== undefined) clearTimeout(usageTimer);
      usageTimer = undefined;
      pendingUsage = undefined;
      phase = "exited";
      held = [];
      append({
        source: "cli",
        type: "agent.exited",
        ...id,
        status,
        exit_code: exitCode,
        recovered: false,
        ...(reply ? { reply } : {}),
      });
    },
    /** Waits for queued writes; returns the first write failure once. */
    async drain(): Promise<string | undefined> {
      await queue;
      const result = failure;
      failure = undefined;
      return result;
    },
  };
}

export type AttemptRecorder = ReturnType<typeof attemptRecorder>;
