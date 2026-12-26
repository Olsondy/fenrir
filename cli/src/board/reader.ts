import { open, readdir, realpath } from "node:fs/promises";
import { basename, join, posix, relative, win32 } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { EventReader } from "../events/reader.js";
import type { RunEvent } from "../events/schema.js";
import { needsSupervisor, readHost, supervisorAlive } from "../host/state.js";
import { isInside } from "../run/paths.js";
import {
  readReplaced,
  retryTransient,
  runDirectory,
  runSchema,
  validateId,
} from "../run/store.js";
import type { RunSnapshot } from "./types.js";

export const fileReadLimit = 256 * 1024;
const titleLimit = 200;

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

/** The first Markdown heading outside code, as plain text; null without one. */
export function requirementTitle(text: string): string | null {
  let fence: string | null = null;
  for (const line of text.split(/\r?\n/)) {
    const mark = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (mark) {
      if (!fence) fence = mark;
      else if (mark.startsWith(fence)) fence = null;
      continue;
    }
    if (fence) continue;
    const title = /^ {0,3}#{1,6}\s+(.*?)(?:\s+#+)?\s*$/
      .exec(line)?.[1]
      ?.replace(/^requirement:\s*(.)/i, (_, first: string) =>
        first.toUpperCase(),
      )
      .replace(/`|\*\*/g, "")
      .trim();
    if (title) return title.slice(0, titleLimit);
  }
  return null;
}

/** The host's record says it is at work, but nothing keeps it running. */
async function hostInterrupted(root: string, runId: string): Promise<boolean> {
  try {
    const host = await readHost(root, runId);
    return (
      host !== null &&
      needsSupervisor(host.state) &&
      !(await supervisorAlive(root, runId))
    );
  } catch {
    // An unreadable record says nothing about the host; the events still do.
    return false;
  }
}

export class RunReader {
  private events: RunEvent[] = [];
  /** Kept once found: fenrir writes the requirement before the host starts and never again. */
  private title: string | null = null;
  private readonly eventReader: EventReader;
  private readonly directory: string;

  constructor(
    private readonly root: string,
    private readonly runId: string,
  ) {
    this.directory = runDirectory(root, runId);
    this.eventReader = new EventReader(
      join(this.directory, "events.jsonl"),
      (event) => this.events.push(event),
      () => {
        this.events = [];
      },
    );
  }

  async read(): Promise<RunSnapshot> {
    await this.eventReader.poll();
    let run: RunSnapshot["run"] = null;
    let runError: string | null = null;
    try {
      run = runSchema.parse(
        JSON.parse(await readReplaced(join(this.directory, "run.json"))),
      );
    } catch (error) {
      if (!missing(error)) {
        runError = String(
          error instanceof Error ? error.message : error,
        ).replace(/\s*[\r\n]+\s*/g, " ");
      }
    }
    try {
      this.title ??= requirementTitle(
        await readReplaced(join(this.directory, "requirement.md")),
      );
    } catch (error) {
      if (!missing(error)) throw error;
    }
    return {
      id: this.runId,
      project: basename(this.root),
      events: [...this.events],
      malformed_lines: this.eventReader.malformed,
      run,
      run_error: runError,
      files: await runFiles(this.root, this.runId),
      requirement_title: this.title,
      host_interrupted: await hostInterrupted(this.root, this.runId),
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
