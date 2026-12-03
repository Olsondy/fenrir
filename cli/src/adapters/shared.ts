import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { z } from "zod";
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

export function events(output: string): RecordValue[] {
  const parse = (source: string) => {
    try {
      return record(JSON.parse(source));
    } catch {
      return undefined;
    }
  };
  const single = parse(output);
  if (single) return [single];
  return output.split(/\r?\n/).flatMap((line) => {
    const event = parse(line);
    return event ? [event] : [];
  });
}

export function errorText(value: unknown): string {
  if (typeof value === "string") return value;
  const error = record(value);
  return text(error?.message) ?? "";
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

export function requireSessionId(sessionId: string): void {
  if (!sessionId.trim() || sessionId.startsWith("-")) {
    throw new Error(
      "Provide a non-empty session id that does not start with '-'.",
    );
  }
}
