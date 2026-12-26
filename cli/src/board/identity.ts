import { createHash } from "node:crypto";
import { readdir, readFile, rm } from "node:fs/promises";
import { get } from "node:http";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { samePath } from "../run/paths.js";
import { processExists } from "../run/process.js";
import {
  createLock,
  readReplaced,
  recoverDeadLock,
  retryTransient,
} from "../run/store.js";

export const boardRecordSchema = z.strictObject({
  id: z.uuid(),
  pid: z.number().int().positive().max(2_147_483_647),
  port: z.number().int().min(1).max(65535),
});
export const boardIdentitySchema = z.strictObject({
  app: z.literal("fenrir-board"),
  id: z.uuid(),
  pid: z.number().int().positive().max(2_147_483_647),
  root: z.string().min(1),
  build: z.string().min(1),
  started_by: z.enum(["auto", "user"]),
});
export type BoardIdentity = z.infer<typeof boardIdentitySchema>;
export type RunningBoard = BoardIdentity & { port: number; url: string };
/** How long a page waits before it connects again. */
export const pageRetryMs = 2000;
/** Names a project to its pages, so that one never shows another project's board. */
export const projectKey = (root: string) =>
  createHash("sha256").update(root).digest("hex").slice(0, 16);
export const boardRecordPath = (commonDir: string) =>
  join(commonDir, "fenrir-board.json");

/** Hash names and bytes in a stable order, independent of timestamps. */
export async function boardBuild(
  directory = fileURLToPath(new URL("../", import.meta.url)),
): Promise<string> {
  const hash = createHash("sha256");
  const visit = async (relative: string) => {
    const entries = await readdir(join(directory, relative), {
      withFileTypes: true,
    });
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const name = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await visit(name);
      else if (entry.isFile()) {
        const bytes = await readFile(join(directory, name));
        hash.update(`${Buffer.byteLength(name)}:${name}:${bytes.length}:`);
        hash.update(bytes);
      }
    }
  };
  await visit("");
  return hash.digest("hex");
}

export async function readBoardRecord(commonDir: string) {
  let text: string;
  try {
    text = await readReplaced(boardRecordPath(commonDir));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  try {
    return boardRecordSchema.parse(JSON.parse(text));
  } catch {
    return null;
  } // A damaged hint never authorizes a signal.
}

/** Call under the board lock, or while the owner still serves its identity. */
export async function removeBoardRecord(
  commonDir: string,
  id: string,
): Promise<void> {
  if ((await readBoardRecord(commonDir))?.id === id)
    await retryTransient(() => rm(boardRecordPath(commonDir), { force: true }));
}

/** The record alone never proves ownership of a process. */
export async function findBoard(
  root: string,
  commonDir: string,
): Promise<RunningBoard | null> {
  const record = await readBoardRecord(commonDir);
  if (!record) return null;
  const url = `http://127.0.0.1:${record.port}/`;
  const answer = await new Promise<unknown>((resolve, reject) => {
    let connected = false;
    let finished = false;
    const finish = (value: unknown, error?: Error) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      request.destroy();
      if (error) reject(error);
      else resolve(value);
    };
    const request = get(`${url}api/board`, (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => {
        body += chunk;
        if (body.length > 64 * 1024) finish(null);
      });
      response.on("error", () => finish(null));
      response.on("end", () => {
        try {
          finish(response.statusCode === 200 ? JSON.parse(body) : null);
        } catch {
          finish(null);
        }
      });
    });
    request.on("socket", (socket) => {
      connected = !socket.connecting;
      socket.once("connect", () => {
        connected = true;
      });
    });
    request.on("error", () => finish(null));
    const timer = setTimeout(() => {
      if (connected && processExists(record.pid))
        finish(
          null,
          new Error(
            `The board at ${url} did not answer within 1 second. Retry or stop it before starting another board.`,
          ),
        );
      else finish(null);
    }, 1000);
  });
  const parsed = boardIdentitySchema.safeParse(answer);
  if (!parsed.success) return null;
  const identity = parsed.data;
  if (
    identity.id !== record.id ||
    identity.pid !== record.pid ||
    !samePath(identity.root, root)
  )
    return null;
  return { ...identity, port: record.port, url };
}

/** Call under withBoardLock, including the final identity check. */
export async function endBoard(
  root: string,
  commonDir: string,
  board: RunningBoard,
): Promise<void> {
  const confirmed = await findBoard(root, commonDir);
  if (!confirmed || confirmed.id !== board.id) return;
  try {
    process.kill(confirmed.pid, "SIGTERM");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
  }
  const deadline = performance.now() + 5000;
  while (processExists(confirmed.pid)) {
    if (performance.now() >= deadline)
      throw new Error(
        `The board at ${board.url} did not stop within 5 seconds.`,
      );
    await sleep(25);
  }
  await removeBoardRecord(commonDir, confirmed.id);
}

export async function withBoardLock<T>(
  commonDir: string,
  operation: () => Promise<T>,
): Promise<T> {
  const lock = join(commonDir, "fenrir-board.lock");
  const deadline = performance.now() + 5000;
  while (!(await createLock(lock))) {
    await recoverDeadLock(lock);
    if (performance.now() >= deadline)
      throw new Error("The board lock did not become free within 5 seconds.");
    await sleep(25);
  }
  try {
    return await operation();
  } finally {
    await retryTransient(() => rm(lock, { force: true }));
  }
}
