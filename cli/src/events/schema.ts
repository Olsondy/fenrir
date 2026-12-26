import { z } from "zod";
import { agentKindSchema } from "../config/schema.js";

export const taskStatusSchema = z.enum([
  "planned",
  "ready",
  "running",
  "checking",
  "rework",
  "waiting-user",
  "done",
  "failed",
  "dropped",
]);
export type TaskStatus = z.infer<typeof taskStatusSchema>;

/** A review task's outcome, recorded with `task set <task> done --verdict`. */
export const taskVerdictSchema = z.enum(["passed", "needs_changes"]);
export type TaskVerdict = z.infer<typeof taskVerdictSchema>;

export const phaseSchema = z.enum([
  "plan",
  "signoff",
  "build",
  "review",
  "ci",
  "merge",
]);
export type Phase = z.infer<typeof phaseSchema>;

export const runLevelSchema = z.preprocess(
  (value) => (value === "light" ? "lite" : value),
  z.enum(["lite", "full"]),
);
export type RunLevel = z.infer<typeof runLevelSchema>;

const tokenCount = z.number().int().nonnegative();

/** A cost as the vendor reports it; `currency` is ISO 4217 or a vendor unit such as `credits`. */
export const usageCostSchema = z.object({
  amount: z.number().finite().nonnegative(),
  currency: z.string().trim().min(1),
});
export type UsageCost = z.infer<typeof usageCostSchema>;

/**
 * One agent attempt's cumulative usage. Every field is optional: a field the
 * vendor did not report is absent, never 0. `input_tokens` includes cached
 * input; `cached_input_tokens` is the part served from cache.
 */
export const tokenUsageSchema = z
  .object({
    input_tokens: tokenCount.optional(),
    cached_input_tokens: tokenCount.optional(),
    output_tokens: tokenCount.optional(),
    reasoning_tokens: tokenCount.optional(),
    context_used: tokenCount.optional(),
    context_size: tokenCount.optional(),
    cost: usageCostSchema.optional(),
  })
  .refine((usage) => Object.keys(usage).length > 0, {
    message: "Usage must include at least one field.",
  });
export type TokenUsage = z.infer<typeof tokenUsageSchema>;

/** Why a managed host stopped and an answer from the user cannot help. */
export const blockReasonSchema = z.enum([
  "preflight",
  "permission",
  "no-progress",
  "max-turns",
  "turn-failed",
  "error",
]);
export type BlockReason = z.infer<typeof blockReasonSchema>;

const envelope = { at: z.iso.datetime(), run: z.string() };
const cli = { ...envelope, source: z.literal("cli") };
const host = { ...envelope, source: z.literal("host") };
const attempt = { agent: z.string(), attempt: z.number().int().positive() };

/** The start of a handed-over text; `file` in the run's `messages/` holds all of it. */
const handover = {
  file: z.string().min(1),
  excerpt: z.string(),
  /** Length of the whole text. */
  chars: z.number().int().nonnegative(),
};

export const eventSchema = z.discriminatedUnion("type", [
  z.object({
    ...cli,
    ...attempt,
    type: z.literal("agent.dispatched"),
    role: z.string(),
    kind: agentKindSchema,
    branch: z.string(),
    task: z.string().nullable(),
    resumed: z.boolean(),
    new_session: z.enum(["provider", "home", "requested"]).optional(),
    home: z.string().optional(),
    /** The role's configured model; absent when the vendor default applies. */
    model: z.string().min(1).optional(),
    effort: z.string().min(1).optional(),
    /**
     * What the agent was sent; absent in older logs. The file holds the role instructions, the
     * prompt and any attached diff; `start` and `end` bound the prompt, which the excerpt shows.
     */
    sent: z
      .object({
        ...handover,
        start: z.number().int().nonnegative(),
        end: z.number().int().nonnegative(),
      })
      .optional(),
  }),
  z.object({
    ...cli,
    ...attempt,
    type: z.literal("agent.started"),
    pid: z.number().int().positive().nullable(),
  }),
  z.object({
    ...cli,
    ...attempt,
    type: z.literal("agent.session"),
    session_id: z.string(),
  }),
  z.object({
    ...cli,
    ...attempt,
    type: z.literal("agent.exited"),
    status: z.enum(["succeeded", "failed"]),
    exit_code: z.number().int().nullable(),
    recovered: z.boolean(),
    /** The agent's final message; absent in older logs and when the monitor never got one. */
    reply: z.object(handover).optional(),
  }),
  z.object({ ...cli, ...attempt, type: z.literal("agent.reported") }),
  z.object({
    ...envelope,
    ...attempt,
    source: z.literal("agent"),
    type: z.literal("agent.activity"),
    kind: z.enum(["command", "file_change", "tool", "message"]),
    summary: z.string(),
    detail: z.string().optional(),
    item: z.string().optional(),
    state: z.enum(["started", "completed", "failed"]).optional(),
  }),
  z.object({
    ...envelope,
    ...attempt,
    source: z.literal("agent"),
    type: z.literal("agent.model"),
    /** The model the agent's own stream names. */
    model: z.string().min(1),
  }),
  z.object({
    ...envelope,
    ...attempt,
    source: z.literal("agent"),
    type: z.literal("agent.usage"),
    /** Cumulative for this attempt; the latest record replaces earlier ones. */
    usage: tokenUsageSchema,
  }),
  z.object({
    ...host,
    type: z.literal("task.added"),
    branch: z.string().optional(),
    task: z.string(),
    title: z.string(),
    owner: z.string(),
    after: z.array(z.string()),
  }),
  z.object({
    ...cli,
    type: z.literal("task.issue"),
    task: z.string(),
    issue: z.number().int().positive(),
    url: z.string(),
  }),
  z.object({
    ...host,
    type: z.literal("task.status"),
    task: z.string(),
    status: taskStatusSchema,
    note: z.string().optional(),
    ref: z.string().optional(),
    /** Only with status `done`. */
    verdict: taskVerdictSchema.optional(),
    /** Only with status `rework`: the task whose check sent this one back. */
    by: z.string().optional(),
  }),
  z.object({
    ...host,
    type: z.literal("phase.marked"),
    phase: phaseSchema,
    level: runLevelSchema.optional(),
    note: z.string().optional(),
    /** The requirement's title, for runs shown on the tracking board. */
    title: z.string().trim().min(1).optional(),
    /** GitHub issues this run works on; the latest record that names any wins. */
    issues: z.array(z.number().int().positive()).min(1).optional(),
  }),
  /** The managed host (ADR 0009): fenrir started it, or continues it after a block. */
  z.object({
    ...cli,
    type: z.literal("host.started"),
    branch: z.string(),
    resumed: z.boolean(),
    level: runLevelSchema.optional(),
  }),
  z.object({
    ...cli,
    type: z.literal("host.turn_started"),
    turn: z.number().int().positive(),
    fresh: z.literal(true).optional(),
    model: z.string().min(1).optional(),
    effort: z.string().min(1).optional(),
  }),
  z.object({
    ...cli,
    type: z.literal("host.turn_ended"),
    turn: z.number().int().positive(),
    status: z.enum(["succeeded", "failed"]),
    model: z.string().min(1).optional(),
    /** This turn's tokens and cost; the context as the turn left it. */
    usage: tokenUsageSchema.optional(),
  }),
  z.object({
    ...cli,
    type: z.literal("host.blocked"),
    reason: blockReasonSchema,
    note: z.string(),
  }),
  z.object({
    ...cli,
    type: z.literal("host.closed"),
    /** `done` passed the closing checks; `stopped` skipped them on request. */
    status: z.enum(["done", "stopped"]),
    note: z.string().optional(),
  }),
]);

export type RunEvent = z.infer<typeof eventSchema>;

export type Reply = NonNullable<
  Extract<RunEvent, { type: "agent.exited" }>["reply"]
>;

type WithoutEnvelope<T> = T extends unknown ? Omit<T, "at" | "run"> : never;
/** An event as a writer supplies it; the log adds `at` and `run`. */
export type NewEvent = WithoutEnvelope<RunEvent>;
