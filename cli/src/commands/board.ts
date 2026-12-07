import { type BoardServer, startBoardServer } from "../board/server.js";
import { projectPaths, validateId } from "../run/store.js";

export interface BoardOptions {
  run?: string;
  /** GitHub issue number of a spec to open first. */
  spec?: string;
  port?: string;
}

function parsePort(value: string): number {
  const port = Number(value);
  if (!/^\d+$/.test(value) || !Number.isInteger(port) || port > 65535) {
    throw new Error(`Invalid port "${value}". Use a number from 0 to 65535.`);
  }
  return port;
}

/** Starts the read-only board for the current repository; resolves once it listens. */
export async function board(
  options: BoardOptions,
  cwd = process.cwd(),
  onWarning: (message: string) => void = (message) => console.error(message),
): Promise<{ server: BoardServer; url: string }> {
  if (options.run !== undefined && options.spec !== undefined) {
    throw new Error("Pass --run or --spec, not both.");
  }
  if (options.run !== undefined) validateId(options.run);
  if (options.spec !== undefined && !/^[1-9]\d{0,9}$/.test(options.spec)) {
    throw new Error(
      `Invalid spec "${options.spec}". Use the GitHub issue number of the spec, for example --spec 42.`,
    );
  }
  const port = options.port === undefined ? undefined : parsePort(options.port);
  const { root } = await projectPaths(cwd);
  const server = await startBoardServer({
    root,
    ...(port === undefined ? {} : { port, strictPort: true }),
    onWarning,
  });
  const url = options.run
    ? `${server.url}#run=${encodeURIComponent(options.run)}`
    : options.spec
      ? `${server.url}#spec=${options.spec}`
      : server.url;
  return { server, url };
}
