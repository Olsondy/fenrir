import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { loadConfig } from "../config/index.js";
import { startDetached } from "../run/detached.js";
import { projectPaths } from "../run/store.js";
import { boardBuild, endBoard, findBoard, withBoardLock } from "./identity.js";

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

/** Board failures must never undo a running host. All transitions hold one project lock. */
export async function ensureBoard(
  root: string,
  run: string,
  opener: BrowserOpener = openBrowser,
): Promise<string | undefined> {
  try {
    if (
      !shouldStartBoard(await loadConfig(root), process.env, process.platform)
    )
      return undefined;
    const paths = await projectPaths(root);
    const build = await boardBuild();
    return await withBoardLock(paths.commonDir, async () => {
      let running = await findBoard(paths.root, paths.commonDir);
      let port: number | undefined;
      if (running && running.build !== build && running.started_by === "auto") {
        port = running.port;
        await endBoard(paths.root, paths.commonDir, running);
        running = null;
      }
      let started = false;
      if (!running) {
        const extension = import.meta.url.endsWith(".ts") ? "ts" : "js";
        await startDetached(
          new URL(`./worker.${extension}`, import.meta.url),
          {
            root: paths.root,
            commonDir: paths.commonDir,
            port,
          },
          { cwd: homedir(), label: "Board", timeoutMs: 5000 },
        );
        started = true;
        running = await findBoard(paths.root, paths.commonDir);
        if (!running)
          throw new Error(
            "The board reported ready but its identity could not be confirmed.",
          );
      }
      const url = `${running.url}#run=${encodeURIComponent(run)}`;
      const line = `Board: ${url}`;
      if (started) {
        try {
          await opener(url);
        } catch {
          return `${line} (the browser could not be opened)`;
        }
      }
      return running.build !== build
        ? `${line} (runs another version of fenrir; restart it)`
        : line;
    });
  } catch (error) {
    const reason = (error instanceof Error ? error.message : String(error))
      .replace(/\s*[\r\n\u2028\u2029]+\s*/g, " ")
      .trim();
    return `The board did not start: ${reason}`;
  }
}
