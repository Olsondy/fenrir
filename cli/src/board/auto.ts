import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { performance } from "node:perf_hooks";
import { setTimeout as sleep } from "node:timers/promises";
import { loadConfig } from "../config/index.js";
import { startDetached } from "../run/detached.js";
import { projectPaths } from "../run/store.js";
import {
  boardBuild,
  endBoard,
  findBoard,
  pageRetryMs,
  type RunningBoard,
  readBoardRecord,
  withBoardLock,
} from "./identity.js";

export type BrowserOpener = (url: string) => Promise<void>;

export function shouldStartBoard(
  config: { board: { auto_start: boolean } },
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): boolean {
  return (
    config.board.auto_start &&
    (!env.CI || ["0", "false"].includes(env.CI)) &&
    env.FENRIR_BOARD_AUTO_START !== "0" &&
    env.SSH_CONNECTION === undefined &&
    env.SSH_TTY === undefined &&
    (platform !== "linux" || !!(env.DISPLAY || env.WAYLAND_DISPLAY))
  );
}

export const openBrowser: BrowserOpener = (url) =>
  new Promise((resolve, reject) => {
    const [command, args] =
      process.platform === "win32"
        ? (["rundll32", ["url.dll,FileProtocolHandler", url]] as const)
        : process.platform === "darwin"
          ? (["open", [url]] as const)
          : (["xdg-open", [url]] as const);
    const child = spawn(command, args, {
      shell: false,
      windowsHide: true,
      detached: true,
      stdio: "ignore",
    });
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });

export interface BoardOpenOptions {
  opener?: BrowserOpener;
  /** How long a page left open from an earlier board gets to reconnect. */
  reconnectMs?: number;
}

/** A page tries again `pageRetryMs` after its connection broke; the rest is for a busy machine. */
const defaultReconnectMs = pageRetryMs * 1.5;

function oneLine(error: unknown): string {
  return (error instanceof Error ? error.message : String(error))
    .replace(/\s*[\r\n\u2028\u2029]+\s*/g, " ")
    .trim();
}

function runUrl(board: RunningBoard, run: string): string {
  return `${board.url}#run=${encodeURIComponent(run)}`;
}

/** Whether a page connects to a board that was just started. */
async function pageConnects(
  board: RunningBoard,
  waitMs: number,
): Promise<boolean> {
  const deadline = performance.now() + waitMs;
  for (;;) {
    const left = deadline - performance.now();
    if (left <= 0) return false;
    // A failed request is not a page; the next one or the deadline decides.
    const connected = await fetch(`${board.url}api/pages`, {
      signal: AbortSignal.timeout(Math.ceil(left)),
    })
      .then((response) => response.json() as Promise<{ connected?: unknown }>)
      .then(
        (answer) => answer.connected === true,
        () => false,
      );
    if (connected) return true;
    await sleep(Math.min(100, Math.max(0, deadline - performance.now())));
  }
}

/**
 * Makes sure that the project's board runs, and opens the browser only when
 * none ran before and no page left open reconnects. Returns one line for the
 * user: the address, or why there is none. Board failures never affect a run,
 * so this does not throw. All transitions hold one project lock.
 */
export async function ensureBoard(
  root: string,
  run: string,
  options: BoardOpenOptions = {},
): Promise<string | undefined> {
  try {
    if (
      !shouldStartBoard(await loadConfig(root), process.env, process.platform)
    )
      return undefined;
    const paths = await projectPaths(root);
    const build = await boardBuild();
    const { board, fresh } = await withBoardLock(paths.commonDir, async () => {
      const running = await findBoard(paths.root, paths.commonDir);
      const replace =
        running !== null &&
        running.build !== build &&
        running.started_by === "auto";
      if (running && !replace) return { board: running, fresh: false };
      // A board that was killed leaves its record, and its pages still try that port.
      const port =
        running?.port ?? (await readBoardRecord(paths.commonDir))?.port;
      if (running) await endBoard(paths.root, paths.commonDir, running);
      const extension = import.meta.url.endsWith(".ts") ? "ts" : "js";
      await startDetached(
        new URL(`./worker.${extension}`, import.meta.url),
        { root: paths.root, commonDir: paths.commonDir, port },
        { cwd: homedir(), label: "Board", timeoutMs: 5000 },
      );
      const started = await findBoard(paths.root, paths.commonDir);
      if (!started)
        throw new Error(
          "The board reported ready but its identity could not be confirmed.",
        );
      return { board: started, fresh: !running };
    });
    const url = runUrl(board, run);
    const line = `Board: ${url}`;
    // Outside the lock: another run that finds this board need not wait for a page.
    if (
      fresh &&
      !(await pageConnects(board, options.reconnectMs ?? defaultReconnectMs))
    ) {
      try {
        await (options.opener ?? openBrowser)(url);
      } catch (error) {
        return `${line} (the browser could not be opened: ${oneLine(error)})`;
      }
    }
    return board.build !== build
      ? `${line} (runs another version of fenrir; restart it)`
      : line;
  } catch (error) {
    return `The board did not start: ${oneLine(error)}`;
  }
}

/**
 * What `host start` and `host resume` can say about the board before the
 * supervisor takes care of it. Starts nothing and never fails.
 */
export async function boardNotice(
  root: string,
  run: string,
  hasTasks: boolean,
): Promise<string | undefined> {
  try {
    if (
      !shouldStartBoard(await loadConfig(root), process.env, process.platform)
    )
      return undefined;
    const paths = await projectPaths(root);
    const running = await findBoard(paths.root, paths.commonDir);
    if (running) return `Board: ${runUrl(running, run)}`;
  } catch {
    // The supervisor meets the same problem and records it.
  }
  return `The board starts ${hasTasks ? "now" : "with the run's first task"}. fenrir status --run ${run} then shows its address.`;
}
