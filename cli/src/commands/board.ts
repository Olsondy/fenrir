import { stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { collectBoardSnapshot, writeBoardExport } from "../board/export.js";
import { GitHubTracker } from "../board/github.js";
import {
  boardBuild,
  endBoard,
  findBoard,
  withBoardLock,
} from "../board/identity.js";
import { renderBoardPage } from "../board/page.js";
import {
  type BoardServer,
  startBoardServer,
  type TrackerSource,
} from "../board/server.js";
import type { BoardStart } from "../board/types.js";
import { projectPaths, validateId } from "../run/store.js";

export interface BoardOptions {
  stop?: boolean;
  run?: string;
  /** GitHub issue number of a spec to open first. */
  spec?: string;
  port?: string;
  /** Write the board to this static HTML file instead of serving it. */
  out?: string;
}

function parsePort(value: string): number {
  const port = Number(value);
  if (!/^\d+$/.test(value) || !Number.isInteger(port) || port > 65535) {
    throw new Error(`Invalid port "${value}". Use a number from 0 to 65535.`);
  }
  return port;
}

/** Checks `--run` and `--spec`; returns the page to open first, if any. */
function startOf(options: BoardOptions): BoardStart | undefined {
  if (options.run !== undefined && options.spec !== undefined) {
    throw new Error("Pass --run or --spec, not both.");
  }
  if (options.run !== undefined) {
    return { kind: "run", id: validateId(options.run) };
  }
  if (options.spec !== undefined) {
    if (!/^[1-9]\d{0,9}$/.test(options.spec)) {
      throw new Error(
        `Invalid spec "${options.spec}". Use the GitHub issue number of the spec, for example --spec 42.`,
      );
    }
    return { kind: "spec", number: Number(options.spec) };
  }
  return undefined;
}

/** Starts the local board for the current repository; resolves once it listens. */
export async function board(
  options: BoardOptions,
  cwd = process.cwd(),
  onWarning: (message: string) => void = (message) => console.error(message),
): Promise<{ server?: BoardServer; url: string } | { message: string }> {
  if (
    options.stop &&
    [options.run, options.spec, options.port, options.out].some(
      (value) => value !== undefined,
    )
  ) {
    throw new Error(
      "--stop cannot be combined with --run, --spec, --port or --out.",
    );
  }
  if (options.out !== undefined) {
    throw new Error("--out writes a file; use exportBoard for it.");
  }
  startOf(options);
  const port = options.port === undefined ? undefined : parsePort(options.port);
  const { root, commonDir } = await projectPaths(cwd);
  return withBoardLock(commonDir, async () => {
    const running = await findBoard(root, commonDir);
    if (options.stop) {
      if (!running) return { message: "No board is running for this project." };
      await endBoard(root, commonDir, running);
      return { message: `Stopped the board at ${running.url}.` };
    }
    const build = await boardBuild();
    if (running && port !== undefined && port !== 0 && port !== running.port) {
      throw new Error(
        `The board is already running at ${running.url}. Use fenrir board --stop before choosing another port.`,
      );
    }
    let server: BoardServer | undefined;
    let address = running?.url;
    if (
      !running ||
      (running.build !== build && running.started_by === "auto")
    ) {
      if (running) await endBoard(root, commonDir, running);
      server = await startBoardServer({
        root,
        build,
        ...(port === undefined
          ? running
            ? { port: running.port }
            : {}
          : { port, strictPort: true }),
        onWarning,
      });
      address = server.url;
    } else if (running.build !== build) {
      onWarning(
        "The board runs another version of fenrir and should be restarted.",
      );
    }
    if (!address) throw new Error("The board has no listening address.");
    const url = options.run
      ? `${address}#run=${encodeURIComponent(options.run)}`
      : options.spec
        ? `${address}#spec=${options.spec}`
        : address;
    return { ...(server ? { server } : {}), url };
  });
}

/** What a path names: a directory, something else, or nothing. */
async function pathKind(
  target: string,
): Promise<"directory" | "other" | "missing"> {
  try {
    return (await stat(target)).isDirectory() ? "directory" : "other";
  } catch (error) {
    // ENOTDIR: a part of the path is a file, so nothing can be written there.
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return "missing";
    throw error;
  }
}

/** Writes the board with its data to one HTML file that needs no server; returns its absolute path. */
export async function exportBoard(
  options: BoardOptions,
  cwd = process.cwd(),
  onWarning: (message: string) => void = (message) => console.error(message),
  deps: { tracker?: TrackerSource | null } = {},
): Promise<{ path: string }> {
  if (options.stop) throw new Error("--stop cannot be combined with --out.");
  if (options.out !== undefined && options.port !== undefined) {
    throw new Error("Pass --out or --port, not both.");
  }
  if (!options.out) throw new Error("--out needs a file path.");
  const start = startOf(options);
  // Relative to where the user ran the command, not to the project root.
  const path = resolve(cwd, options.out);
  const directory = dirname(path);
  if ((await pathKind(path)) === "directory") {
    throw new Error(`${path} is a directory. Pass a file path to --out.`);
  }
  if ((await pathKind(directory)) !== "directory") {
    throw new Error(`Directory ${directory} does not exist.`);
  }
  const { root } = await projectPaths(cwd);
  const snapshot = await collectBoardSnapshot({
    root,
    tracker:
      deps.tracker === undefined ? new GitHubTracker(root) : deps.tracker,
    onWarning,
  });
  if (start?.kind === "run") {
    if (Object.hasOwn(snapshot.runs, start.id)) snapshot.start = start;
    else
      onWarning(
        `Run ${start.id} is not on the board; the file opens on the overview.`,
      );
  } else if (start?.kind === "spec") {
    if (Object.hasOwn(snapshot.specs, start.number)) snapshot.start = start;
    else
      onWarning(
        `Spec #${start.number} is not on the board; the file opens on the overview.`,
      );
  }
  await writeBoardExport(path, renderBoardPage({ snapshot }));
  return { path };
}
