import { open, readdir, readFile, realpath } from "node:fs/promises";
import { basename, join, posix, relative, win32 } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { eventSchema, type RunEvent } from "../events/schema.js";
import { isInside } from "../run/paths.js";
import {
  retryTransient,
  runDirectory,
  runSchema,
  validateId,
} from "../run/store.js";
import type { RunSnapshot } from "./types.js";

export const fileReadLimit = 256 * 1024;

function missing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return code === "ENOENT" || code === "ENOTDIR";
}

async function entries(directory: string) {
  try {
    return await retryTransient(() =>
      readdir(directory, { withFileTypes: true }),
    );
  } catch (error) {
    if (missing(error)) return [];
    throw error;
  }
}

export async function listRunIds(root: string): Promise<string[]> {
  return (await entries(join(root, ".fenrir", "runs")))
    .filter((entry) => {
      if (!entry.isDirectory()) return false;
      try {
        validateId(entry.name);
        return true;
      } catch {
        return false;
      }
    })
    .map((entry) => entry.name)
    .sort();
}

async function runFiles(root: string, runId: string): Promise<string[]> {
  const directory = runDirectory(root, runId);
  const prefix = `.fenrir/runs/${runId}`;
  const files: string[] = [];
  const collect = async (relative: string, recursive: boolean) => {
    for (const entry of await entries(join(directory, relative))) {
      if (
        ["logs", "messages", "run.json", "events.jsonl"].includes(
          entry.name.toLowerCase(),
        )
      ) {
        continue;
      }
      const name = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isFile() && (recursive || entry.name.endsWith(".md"))) {
        files.push(`${prefix}/${name}`);
      } else if (recursive && entry.isDirectory()) {
        await collect(name, true);
      }
    }
  };
  await collect("", false);
  for (const name of ["cards", "receipts", "reviews", "prompts"]) {
    await collect(name, false);
  }
  await collect("prototype", true);
  return files.sort();
}

export class RunReader {
  private offset = 0;
  private pending: Buffer = Buffer.alloc(0);
  private events: RunEvent[] = [];
  private malformed = 0;
  private readonly directory: string;

  constructor(
    private readonly root: string,
    private readonly runId: string,
  ) {
    this.directory = runDirectory(root, runId);
  }

  private async readEvents(): Promise<void> {
    let appended: { reset: boolean; bytes: Buffer; offset: number };
    try {
      appended = await retryTransient(async () => {
        const handle = await open(join(this.directory, "events.jsonl"), "r");
        try {
          const { size } = await handle.stat();
          const reset = size < this.offset;
          const start = reset ? 0 : this.offset;
          const bytes = Buffer.alloc(size - start);
          let length = 0;
          while (length < bytes.length) {
            const read = await handle.read(
              bytes,
              length,
              bytes.length - length,
              start + length,
            );
            if (read.bytesRead === 0) break;
            length += read.bytesRead;
          }
          return {
            reset,
            bytes: bytes.subarray(0, length),
            offset: start + length,
          };
        } finally {
          await handle.close();
        }
      });
    } catch (error) {
      if (!missing(error)) throw error;
      appended = { reset: true, bytes: Buffer.alloc(0), offset: 0 };
    }
    if (appended.reset) {
      this.events = [];
      this.pending = Buffer.alloc(0);
      this.malformed = 0;
    }
    this.offset = appended.offset;
    const bytes = Buffer.concat([this.pending, appended.bytes]);
    let start = 0;
    for (
      let end = bytes.indexOf(10);
      end !== -1;
      end = bytes.indexOf(10, start)
    ) {
      const line = bytes
        .subarray(start, end)
        .toString("utf8")
        .replace(/\r$/, "");
      start = end + 1;
      if (!line.trim()) continue;
      try {
        const result = eventSchema.safeParse(JSON.parse(line));
        if (result.success) this.events.push(result.data);
        else this.malformed++;
      } catch {
        this.malformed++;
      }
    }
    this.pending = Buffer.from(bytes.subarray(start));
  }

  async read(): Promise<RunSnapshot> {
    await this.readEvents();
    let run: RunSnapshot["run"] = null;
    let runError: string | null = null;
    try {
      run = runSchema.parse(
        JSON.parse(
          await retryTransient(() =>
            readFile(join(this.directory, "run.json"), "utf8"),
          ),
        ),
      );
    } catch (error) {
      if (!missing(error)) {
        runError = String(
          error instanceof Error ? error.message : error,
        ).replace(/\s*[\r\n]+\s*/g, " ");
      }
    }
    return {
      id: this.runId,
      project: basename(this.root),
      events: [...this.events],
      malformed_lines: this.malformed,
      run,
      run_error: runError,
      files: await runFiles(this.root, this.runId),
    };
  }
}

export class BoardFileError extends Error {
  constructor(readonly status: 403 | 404) {
    super(status === 403 ? "File access denied" : "File not found");
    this.name = "BoardFileError";
  }
}

function normalizeFile(value: string): string {
  const slashes = value.replace(/\\/g, "/");
  const segments = slashes.split("/");
  if (
    posix.isAbsolute(slashes) ||
    win32.isAbsolute(value) ||
    /^[a-z]:/i.test(slashes) ||
    segments.includes("..") ||
    slashes.includes("\0")
  ) {
    throw new BoardFileError(403);
  }
  const normalized = posix.normalize(slashes);
  const parts = normalized.toLowerCase().split("/");
  if (
    parts[0] === ".git" ||
    parts.at(-1) === "run.json" ||
    parts.at(-1) === "events.jsonl" ||
    (parts[0] === ".fenrir" &&
      parts[1] === "runs" &&
      parts.slice(3).some((part) => part === "logs" || part === "messages"))
  ) {
    throw new BoardFileError(403);
  }
  return normalized;
}

export async function readRunFile(
  root: string,
  allowed: readonly string[],
  path: string,
): Promise<{
  path: string;
  content: string;
  size: number;
  truncated: boolean;
}> {
  const normalized = normalizeFile(path);
  const permitted = allowed.some((value) => {
    try {
      return normalizeFile(value) === normalized;
    } catch {
      return false;
    }
  });
  if (!permitted) throw new BoardFileError(403);
  // A listed path may lead through a link to a forbidden file inside the
  // project; check the resolved path against the same rules.
  const file = await readFileInside(root, normalized, normalizeFile);
  return { path: normalized, ...file };
}

/** The start of a file whose resolved path stays inside `directory`. */
export async function readFileInside(
  directory: string,
  path: string,
  checkResolved: (path: string) => void = () => {},
): Promise<{ content: string; size: number; truncated: boolean }> {
  try {
    return await retryTransient(async () => {
      const realRoot = await realpath(directory);
      const target = await realpath(join(directory, path));
      if (!isInside(realRoot, target)) throw new BoardFileError(403);
      checkResolved(relative(realRoot, target));
      const handle = await open(target, "r");
      try {
        const stat = await handle.stat();
        if (!stat.isFile()) throw new BoardFileError(403);
        const buffer = Buffer.alloc(Math.min(fileReadLimit, stat.size));
        let length = 0;
        while (length < buffer.length) {
          const read = await handle.read(
            buffer,
            length,
            buffer.length - length,
            length,
          );
          if (!read.bytesRead) break;
          length += read.bytesRead;
        }
        const decoder = new StringDecoder("utf8");
        const content = decoder.write(buffer.subarray(0, length));
        return {
          content,
          size: stat.size,
          truncated: stat.size > fileReadLimit,
        };
      } finally {
        await handle.close();
      }
    });
  } catch (error) {
    if (missing(error)) throw new BoardFileError(404);
    throw error;
  }
}
