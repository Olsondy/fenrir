import { z } from "zod";
import { agentKindSchema } from "../config/index.js";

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

const envelope = { at: z.iso.datetime(), run: z.string() };
const cli = { ...envelope, source: z.literal("cli") };
const host = { ...envelope, source: z.literal("host") };
const attempt = { agent: z.string(), attempt: z.number().int().positive() };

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
    ...host,
    type: z.literal("task.added"),
    task: z.string(),
    title: z.string(),
    owner: z.string(),
    after: z.array(z.string()),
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
    note: z.string().optional(),
  }),
]);

export type RunEvent = z.infer<typeof eventSchema>;

type WithoutEnvelope<T> = T extends unknown ? Omit<T, "at" | "run"> : never;
/** An event as a writer supplies it; the log adds `at` and `run`. */
export type NewEvent = WithoutEnvelope<RunEvent>;
