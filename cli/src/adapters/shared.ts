import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { z } from "zod";
import { effortSchema } from "../config/schema.js";
import type { TokenUsage, UsageCost } from "../events/schema.js";
import { resolveCommand } from "../run/command.js";

const execute = promisify(execFile);
const recordSchema = z.record(z.string(), z.unknown());
export type RecordValue = z.infer<typeof recordSchema>;

export function record(value: unknown): RecordValue | undefined {
  const result = recordSchema.safeParse(value);
  return result.success ? result.data : undefined;
}

export function text(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export function nonEmpty(value: unknown): string | undefined {
  const result = text(value);
  return result?.trim() ? result : undefined;
}

export function parseJsonRecord(source: string): RecordValue | undefined {
  try {
    return record(JSON.parse(source.trim()));
  } catch {
    return undefined;
  }
}

export function singleLine(value: string): string {
  return value.replace(/[\r\n]+/g, " ");
}

export function firstNonEmptyLine(value: string): string {
  return (
    value
      .split(/\r?\n|\r/)
      .find((line) => line.trim())
      ?.trim() ?? ""
  );
}

export function events(output: string): RecordValue[] {
  const single = parseJsonRecord(output);
  if (single) return [single];
  return output.split(/\r?\n/).flatMap((line) => {
    const event = parseJsonRecord(line);
    return event ? [event] : [];
  });
}

export function errorText(value: unknown): string {
  if (typeof value === "string") return value;
  const error = record(value);
  return text(error?.message) ?? "";
}

/** Names from a vendor's list of tools denied in headless mode. */
export function deniedTools(value: unknown, key: string): string[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    const name = nonEmpty(record(entry)?.[key]);
    return name ? [name] : [];
  });
}

/**
 * Final message for a turn that ended without text. An empty reply is never
 * success: the host would otherwise act on an empty plan, receipt or review.
 */
export function emptyResponseMessage(
  vendor: string,
  denied: string[] = [],
): string {
  return denied.length > 0
    ? `${vendor} returned an empty response; headless mode denied: ${[...new Set(denied)].join(", ")}. Allow these tools in the agent's own settings, or change the prompt so it does not need them.`
    : `${vendor} returned an empty response.`;
}

export async function readVersion(command: string): Promise<string> {
  const [file = command, ...args] = await resolveCommand([
    command,
    "--version",
  ]);
  const { stdout } = await execute(file, args, {
    timeout: 10_000,
    windowsHide: true,
    maxBuffer: 1024 * 1024,
    encoding: "utf8",
    shell: false,
  });
  const version = stdout.match(/\b\d+\.\d+\.\d+(?:-[\w.-]+)?\b/)?.[0];
  if (!version) {
    throw new Error(
      `${command} --version did not return a version. Check agents.<kind>.command and the CLI installation.`,
    );
  }
  return version;
}

/** A bounded, non-interactive vendor model listing. */
export async function readModelList(
  command: string,
  cwd: string,
): Promise<string> {
  const [file = command, ...args] = await resolveCommand([command, "models"]);
  const execution = execute(file, args, {
    cwd,
    timeout: 15_000,
    killSignal: "SIGKILL",
    windowsHide: true,
    maxBuffer: 1024 * 1024,
    encoding: "utf8",
    shell: false,
  });
  execution.child.stdin?.end();
  const { stdout } = await execution;
  return stdout;
}

export function requireSessionId(sessionId: string): void {
  if (!sessionId.trim() || sessionId.startsWith("-")) {
    throw new Error(
      "Provide a non-empty session id that does not start with '-'.",
    );
  }
}

export function requireModel(model: string): void {
  if (!model.trim() || model.trimStart().startsWith("-")) {
    throw new Error(
      "Provide a non-empty model name that does not start with '-'.",
    );
  }
}

/** The vendor flag for a role model, or nothing without one. */
export function modelArgs(flag: string, model: string | undefined): string[] {
  if (model === undefined) return [];
  requireModel(model);
  return [flag, model];
}

/** The vendor flag for reasoning effort, or nothing without one. */
export function effortArgs(effort: string | undefined): string[] {
  if (effort === undefined) return [];
  return ["--effort", effortSchema.parse(effort)];
}

export function nonNegativeInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 0
    ? value
    : undefined;
}

export function nonNegativeNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : undefined;
}

type Count =
  | "input_tokens"
  | "cached_input_tokens"
  | "output_tokens"
  | "reasoning_tokens";
const COUNTS: readonly Count[] = [
  "input_tokens",
  "cached_input_tokens",
  "output_tokens",
  "reasoning_tokens",
];

/** Token counts from raw vendor values; a value that is not a count is left out. */
export function tokenCounts(
  values: Partial<Record<Count, unknown>>,
): TokenUsage {
  return Object.fromEntries(
    COUNTS.flatMap((field) => {
      const value = nonNegativeInteger(values[field]);
      return value === undefined ? [] : [[field, value]];
    }),
  );
}

/** The sum of the counts that are present; undefined when none is. */
export function addCounts(...values: unknown[]): number | undefined {
  const counts = values.flatMap((value) => {
    const count = nonNegativeInteger(value);
    return count === undefined ? [] : [count];
  });
  return counts.length > 0
    ? counts.reduce((sum, count) => sum + count, 0)
    : undefined;
}

/** A session-total cost minus what earlier attempts of the session cost. */
export function subtractCost(
  cost: UsageCost,
  baseline?: TokenUsage,
): UsageCost {
  const earlier =
    baseline?.cost?.currency === cost.currency ? baseline.cost.amount : 0;
  return {
    amount: Math.max(0, cost.amount - earlier),
    currency: cost.currency,
  };
}

/**
 * Session totals minus what earlier attempts counted, clamped at 0. Context
 * fields describe the current state, not a total, and are kept as they are.
 */
export function subtractUsage(
  current: TokenUsage,
  baseline?: TokenUsage,
): TokenUsage {
  const counts = Object.fromEntries(
    COUNTS.flatMap((field) => {
      const value = current[field];
      return value === undefined
        ? []
        : [[field, Math.max(0, value - (baseline?.[field] ?? 0))]];
    }),
  );
  return {
    ...current,
    ...counts,
    ...(current.cost ? { cost: subtractCost(current.cost, baseline) } : {}),
  };
}

/** Drops a snapshot equal to the last one reported, or an empty one. */
export function usageReporter() {
  let last = "{}";
  return (usage: TokenUsage): TokenUsage | undefined => {
    const key = JSON.stringify(usage);
    if (key === last || key === "{}") return undefined;
    last = key;
    return usage;
  };
}
