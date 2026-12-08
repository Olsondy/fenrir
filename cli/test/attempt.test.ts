import { afterEach, describe, expect, it, vi } from "vitest";
import { attemptRecorder, USAGE_INTERVAL_MS } from "../src/events/attempt.js";
import type { NewEvent } from "../src/events/schema.js";

const id = { agent: "agent-1", attempt: 1 };

function setup(fail?: (event: NewEvent) => boolean) {
  const written: NewEvent[] = [];
  const recorder = attemptRecorder(id, async (event) => {
    if (fail?.(event)) throw new Error("disk full");
    written.push(event);
  });
  const activity = (summary: string): NewEvent => ({
    source: "agent",
    type: "agent.activity",
    ...id,
    kind: "message",
    summary,
  });
  const types = () =>
    written.map((event) =>
      event.type === "agent.activity"
        ? `activity:${event.summary}`
        : event.type,
    );
  return { recorder, activity, types, written };
}

describe("attempt recorder", () => {
  it("writes start, one session, activity and one exit in that order whatever the call order", async () => {
    const { recorder, activity, types, written } = setup();
    recorder.activity(activity("early"));
    recorder.session("s-1");
    recorder.session("s-1");
    recorder.started(42);
    recorder.started(43);
    recorder.session("s-2");
    recorder.activity(activity("late"));
    recorder.exited("succeeded", 0);
    recorder.exited("failed", 1);
    recorder.activity(activity("after exit"));
    expect(await recorder.drain()).toBeUndefined();
    expect(types()).toEqual([
      "agent.started",
      "agent.session",
      "activity:early",
      "activity:late",
      "agent.exited",
    ]);
    expect(written[0]).toMatchObject({ pid: 42 });
    expect(written[1]).toMatchObject({ session_id: "s-1" });
    expect(written[4]).toMatchObject({ status: "succeeded", exit_code: 0 });
  });

  it("records a session found after the start", async () => {
    const { recorder, types } = setup();
    recorder.started(1);
    recorder.session("s-1");
    recorder.exited("succeeded", 0);
    await recorder.drain();
    expect(types()).toEqual(["agent.started", "agent.session", "agent.exited"]);
  });

  it("writes only the exit for an attempt that never started", async () => {
    const { recorder, activity, types } = setup();
    recorder.session("s-1");
    recorder.activity(activity("never shown"));
    recorder.exited("failed", null);
    await recorder.drain();
    expect(types()).toEqual(["agent.exited"]);
  });

  it("keeps writing after a failed write and reports the first failure once", async () => {
    const { recorder, types } = setup(
      (event) => event.type === "agent.started",
    );
    recorder.started(1);
    recorder.exited("succeeded", 0);
    expect(await recorder.drain()).toBe("disk full");
    expect(await recorder.drain()).toBeUndefined();
    expect(types()).toEqual(["agent.exited"]);
  });
});

describe("attempt recorder usage and model", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const usageOf = (written: NewEvent[]) =>
    written.flatMap((event) =>
      event.type === "agent.usage" ? [event.usage.output_tokens] : [],
    );

  it("holds the model like activity and records each model once", async () => {
    const { recorder, types, written } = setup();
    recorder.model("model-a");
    recorder.started(1);
    recorder.model("model-a");
    recorder.model("model-b");
    recorder.exited("succeeded", 0);
    recorder.model("model-c");
    await recorder.drain();
    expect(types()).toEqual([
      "agent.started",
      "agent.model",
      "agent.model",
      "agent.exited",
    ]);
    expect(written[1]).toMatchObject({ model: "model-a" });
    expect(written[2]).toMatchObject({ model: "model-b" });
  });

  it("writes usage at most once per interval and the latest snapshot before exit", async () => {
    vi.useFakeTimers();
    const { recorder, written, types } = setup();
    recorder.usage({ output_tokens: 1 });
    recorder.started(1);
    recorder.usage({ output_tokens: 2 });
    recorder.usage({ output_tokens: 3 });
    expect(usageOf(written)).toEqual([]);
    await vi.advanceTimersByTimeAsync(USAGE_INTERVAL_MS);
    expect(usageOf(written)).toEqual([1, 3]);
    recorder.usage({ output_tokens: 3 });
    recorder.usage({ output_tokens: 4 });
    recorder.exited("succeeded", 0);
    recorder.usage({ output_tokens: 5 });
    await recorder.drain();
    expect(usageOf(written)).toEqual([1, 3, 4]);
    expect(types().at(-1)).toBe("agent.exited");
  });

  it("drops usage of an attempt that never started", async () => {
    const { recorder, written } = setup();
    recorder.usage({ input_tokens: 1 });
    recorder.exited("failed", null);
    await recorder.drain();
    expect(written.map((event) => event.type)).toEqual(["agent.exited"]);
  });
});
