import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { basename } from "node:path";
import { currentRun, validateId } from "../run/store.js";
import { buildRunDetail, sortRunSummaries } from "./model.js";
import { renderBoardPage } from "./page.js";
import {
  BoardFileError,
  listRunIds,
  RunReader,
  readRunFile,
} from "./reader.js";
import type { BoardOverview, RunDetail, RunSnapshot } from "./types.js";

export const defaultBoardPort = 4317;

export interface BoardServerOptions {
  /** Main checkout. */
  root: string;
  /** Preferred port; default 4317. */
  port?: number;
  /** Fail when the port is taken instead of using a free one. */
  strictPort?: boolean;
  pollMs?: number;
  keepaliveMs?: number;
  /** Called with problems that do not stop the board (unreadable run, write errors). */
  onWarning?: (message: string) => void;
}

export interface BoardServer {
  readonly url: string;
  readonly port: number;
  close(): Promise<void>;
}

interface RunState {
  reader: RunReader;
  snapshot: RunSnapshot;
  detail: RunDetail;
  json: string;
}

interface Client {
  res: ServerResponse;
  run: string | null;
}

const pageHeaders = {
  "Content-Type": "text/html; charset=utf-8",
  "Content-Security-Policy":
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
};

function send(
  res: ServerResponse,
  status: number,
  body: string,
  head: boolean,
  type = "application/json; charset=utf-8",
): void {
  res.writeHead(status, {
    "Content-Type": type,
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "no-store",
  });
  res.end(head ? undefined : body);
}

function error(
  res: ServerResponse,
  status: number,
  message: string,
  head: boolean,
) {
  send(res, status, JSON.stringify({ error: message }), head);
}

/** The board's read side: polls the runs and keeps each run's latest detail. */
class BoardState {
  private readonly runs = new Map<string, RunState>();
  private overviewJson = "";
  overview: BoardOverview | null = null;

  constructor(
    private readonly root: string,
    private readonly warn: (message: string) => void,
  ) {}

  /** Refresh every run; returns the ids whose detail changed and whether the overview did. */
  async poll(): Promise<{ runs: string[]; overview: boolean }> {
    const ids = await listRunIds(this.root);
    const changed: string[] = [];
    for (const id of [...this.runs.keys()]) {
      if (!ids.includes(id)) {
        this.runs.delete(id);
        changed.push(id);
      }
    }
    for (const id of ids) {
      const state = this.runs.get(id);
      const reader = state?.reader ?? new RunReader(this.root, id);
      try {
        const snapshot = await reader.read();
        const detail = buildRunDetail(snapshot);
        const json = JSON.stringify(detail);
        if (json !== state?.json) changed.push(id);
        this.runs.set(id, { reader, snapshot, detail, json });
      } catch (cause) {
        this.warn(
          `Cannot read run "${id}": ${cause instanceof Error ? cause.message : String(cause)}`,
        );
      }
    }
    const current = await currentRun(this.root).catch(() => null);
    const runs = sortRunSummaries(
      [...this.runs.values()].map((state) => state.detail.summary),
    );
    const project = basename(this.root);
    const comparable = JSON.stringify({ current, runs, project });
    const overviewChanged = comparable !== this.overviewJson;
    if (overviewChanged || !this.overview) {
      this.overviewJson = comparable;
      this.overview = {
        generated_at: new Date().toISOString(),
        project,
        current_run: current,
        runs,
        // Wired to the GitHub tracker in the server task of this delivery.
        tracker: { state: "loading", repo: null, synced_at: null, error: null },
        specs: [],
        loose: [],
      };
    }
    return { runs: changed, overview: overviewChanged };
  }

  detail(id: string, until?: number): RunDetail | null {
    const state = this.runs.get(id);
    if (!state) return null;
    return until === undefined
      ? state.detail
      : buildRunDetail(state.snapshot, { until });
  }

  json(id: string): string | null {
    return this.runs.get(id)?.json ?? null;
  }

  /** Files a run may serve: its host files and every recorded task ref. */
  allowedFiles(id: string): string[] {
    const detail = this.runs.get(id)?.detail;
    if (!detail) return [];
    return [
      ...new Set([...detail.files, ...detail.tasks.flatMap((t) => t.refs)]),
    ];
  }
}

function listen(server: Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const onError = (cause: Error) => {
      server.off("listening", onListening);
      reject(cause);
    };
    const onListening = () => {
      server.off("error", onError);
      resolve((server.address() as AddressInfo).port);
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, "127.0.0.1");
  });
}

export async function startBoardServer(
  options: BoardServerOptions,
): Promise<BoardServer> {
  const pollMs = options.pollMs ?? 1000;
  const keepaliveMs = options.keepaliveMs ?? 15_000;
  const warned = new Set<string>();
  const warn = (message: string) => {
    if (warned.has(message)) return;
    warned.add(message);
    options.onWarning?.(message);
  };
  const state = new BoardState(options.root, warn);
  await state.poll();
  const clients = new Set<Client>();
  const page = renderBoardPage();
  let port = 0;

  /** Every SSE write goes through here; a client that cannot be written to is dropped. */
  const write = (client: Client, text: string) => {
    if (client.res.destroyed || client.res.writableEnded) {
      clients.delete(client);
      return;
    }
    try {
      client.res.write(text);
    } catch {
      clients.delete(client);
    }
  };
  const event = (client: Client, name: string, data: string) =>
    write(client, `event: ${name}\ndata: ${data}\n\n`);

  const handle = (req: IncomingMessage, res: ServerResponse) => {
    const head = req.method === "HEAD";
    if (req.method !== "GET" && !head) {
      res.setHeader("Allow", "GET, HEAD");
      return error(res, 405, "The board is read-only.", head);
    }
    // Only the loopback names are accepted, so a page on another site cannot
    // reach the board through a DNS name pointing at 127.0.0.1.
    const host = req.headers.host ?? "";
    if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) {
      return error(res, 403, "Unexpected Host header.", head);
    }
    let url: URL;
    try {
      url = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);
    } catch {
      return error(res, 400, "Malformed request target.", head);
    }
    const parts = url.pathname.split("/").filter(Boolean);
    if (url.pathname === "/") {
      res.writeHead(200, pageHeaders);
      return res.end(head ? undefined : page);
    }
    if (url.pathname === "/api/overview") {
      return send(res, 200, JSON.stringify(state.overview), head);
    }
    if (url.pathname === "/api/events") {
      return stream(req, res, url.searchParams.get("run"), head);
    }
    if (parts[0] === "api" && parts[1] === "runs" && parts[2]) {
      let id: string;
      try {
        id = validateId(decodeURIComponent(parts[2]));
      } catch {
        return error(res, 400, "Invalid run id.", head);
      }
      if (parts.length === 3) return runDetail(res, id, url, head);
      if (parts.length === 4 && parts[3] === "file") {
        return void runFile(res, id, url.searchParams.get("path"), head);
      }
    }
    return error(res, 404, "Not found.", head);
  };

  const runDetail = (
    res: ServerResponse,
    id: string,
    url: URL,
    head: boolean,
  ) => {
    const raw = url.searchParams.get("until");
    let until: number | undefined;
    if (raw !== null) {
      until = Number(raw);
      if (!/^\d+$/.test(raw) || !Number.isSafeInteger(until)) {
        return error(res, 400, "until must be a non-negative integer.", head);
      }
    }
    const detail = state.detail(id, until);
    if (!detail) return error(res, 404, `Unknown run "${id}".`, head);
    return send(res, 200, JSON.stringify(detail), head);
  };

  const runFile = async (
    res: ServerResponse,
    id: string,
    path: string | null,
    head: boolean,
  ) => {
    if (!path) return error(res, 400, "path is required.", head);
    try {
      const file = await readRunFile(
        options.root,
        state.allowedFiles(id),
        path,
      );
      send(res, 200, JSON.stringify(file), head);
    } catch (cause) {
      if (cause instanceof BoardFileError) {
        return error(res, cause.status, cause.message, head);
      }
      warn(
        `Cannot read ${path}: ${cause instanceof Error ? cause.message : String(cause)}`,
      );
      error(res, 500, "The file could not be read.", head);
    }
  };

  const stream = (
    req: IncomingMessage,
    res: ServerResponse,
    run: string | null,
    head: boolean,
  ) => {
    let selected: string | null = null;
    if (run !== null) {
      try {
        selected = validateId(run);
      } catch {
        return error(res, 400, "Invalid run id.", head);
      }
    }
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store",
      Connection: "keep-alive",
      "X-Content-Type-Options": "nosniff",
    });
    // HEAD gets the headers only, never a stream.
    if (head) return res.end();
    const client: Client = { res, run: selected };
    clients.add(client);
    const drop = () => clients.delete(client);
    req.on("close", drop);
    res.on("close", drop);
    res.on("error", drop);
    write(client, "retry: 2000\n\n");
    event(client, "overview", JSON.stringify(state.overview));
    const json = selected ? state.json(selected) : null;
    if (json) event(client, "run", json);
  };

  const server = createServer(handle);
  try {
    port = await listen(server, options.port ?? defaultBoardPort);
  } catch (cause) {
    if (
      (cause as NodeJS.ErrnoException).code !== "EADDRINUSE" ||
      options.strictPort
    ) {
      throw cause;
    }
    port = await listen(server, 0);
  }

  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  const tick = async () => {
    try {
      const changed = await state.poll();
      for (const client of clients) {
        if (changed.overview)
          event(client, "overview", JSON.stringify(state.overview));
        if (client.run && changed.runs.includes(client.run)) {
          const json = state.json(client.run);
          if (json) event(client, "run", json);
        }
      }
    } catch (cause) {
      warn(
        `Board refresh failed: ${cause instanceof Error ? cause.message : String(cause)}`,
      );
    }
    if (!stopped) timer = setTimeout(tick, pollMs);
  };
  timer = setTimeout(tick, pollMs);
  const keepalive = setInterval(() => {
    for (const client of clients) write(client, ": keepalive\n\n");
  }, keepaliveMs);

  return {
    url: `http://127.0.0.1:${port}/`,
    port,
    close: async () => {
      stopped = true;
      clearTimeout(timer);
      clearInterval(keepalive);
      for (const client of clients) client.res.end();
      clients.clear();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
