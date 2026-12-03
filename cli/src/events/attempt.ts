import type { NewEvent } from "./schema.js";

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
 */
export function attemptRecorder(
  id: AttemptId,
  write: (event: NewEvent) => Promise<void>,
) {
  let phase: "pending" | "started" | "exited" = "pending";
  let queue = Promise.resolve();
  let failure: string | undefined;
  let session: string | undefined;
  let sessionRecorded = false;
  let held: NewEvent[] = [];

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
  const release = () => {
    for (const event of held) append(event);
    held = [];
  };

  return {
    id,
    /** Agent activity; held until the start record is written. */
    activity(event: NewEvent) {
      if (phase === "pending") held.push(event);
      else if (phase === "started") append(event);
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
    exited(status: "succeeded" | "failed", exitCode: number | null) {
      if (phase === "exited") return;
      if (phase === "started") release();
      phase = "exited";
      held = [];
      append({
        source: "cli",
        type: "agent.exited",
        ...id,
        status,
        exit_code: exitCode,
        recovered: false,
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
