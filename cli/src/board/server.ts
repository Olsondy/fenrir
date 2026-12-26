import { randomBytes, randomUUID } from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { basename, resolve } from "node:path";
import { z } from "zod";
import { createAgyAdapter, getAdapter } from "../adapters/index.js";
import {
  type AgentKind,
  ConfigEditError,
  editConfig,
  editSettings,
} from "../config/index.js";
import { modelNameSchema } from "../config/schema.js";
import { isRelativeCommandPath } from "../run/paths.js";
import {
  atomicWrite,
  currentRun,
  isValidId,
  projectPaths,
  validateId,
} from "../run/store.js";
import { readRoleConfig, usedModels } from "./config.js";
import { GitHubTracker, type TrackerSnapshot } from "./github.js";
import {
  boardBuild,
  boardRecordPath,
  pageRetryMs,
  projectKey,
  removeBoardRecord,
} from "./identity.js";
import { BoardIdle } from "./idle.js";
import { readMessage } from "./message.js";
import { buildRunDetail, replayLog, sortRunSummaries } from "./model.js";
import { boardCsp, renderBoardPage } from "./page.js";
import {
  BoardFileError,
  listRunIds,
  RunReader,
  readRunFile,
} from "./reader.js";
import { buildTrackingBoard, subIssuesOf } from "./tracking.js";
import type {
  BoardOverview,
  BoardRoleConfig,
  ReplayLog,
  RunDetail,
  RunSnapshot,
  SpecDetail,
  TrackerStatus,
} from "./types.js";
import {
  checkWriteRequest,
  configTarget,
  parseChangeBody,
  parseSettingsBody,
  readBody,
  WriteRequestError,
  type WriteTarget,
} from "./write.js";

/** Where specs come from; the default reads GitHub through gh. */
export interface TrackerSource {
  /** One poll; never throws. */
  poll(): Promise<TrackerSnapshot>;
}

const loadingTracker: TrackerStatus = {
  state: "loading",
  repo: null,
  synced_at: null,
  error: null,
};

export const defaultBoardPort = 4317;

export interface BoardServerOptions {
  startedBy?: "auto" | "user";
  build?: string;
  idleMs?: number;
  onIdle?: () => void;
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
  /** Spec source; default: GitHub through gh. `null` turns specs off. */
  tracker?: TrackerSource | null;
  /** Interval between tracker polls while a page is connected; default 30 s. */
  trackerPollMs?: number;
  /** Vendor model source; default: the adapter. `null` disables listing. */
  listModels?: ((kind: AgentKind, command: string) => Promise<string[]>) | null;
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
  spec: number | null;
}

const pageHeaders = {
  "Content-Type": "text/html; charset=utf-8",
  "Content-Security-Policy": boardCsp("live"),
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
export class BoardState {
  private readonly runs = new Map<string, RunState>();
  private overviewJson = "";
  overview: BoardOverview | null = null;
  private current: string | null = null;
  private tracker: TrackerSnapshot = {
    status: loadingTracker,
    specs: [],
    loose: [],
    issues: [],
    details: new Map(),
  };
  rolesConfig: BoardRoleConfig = {
    status: "missing",
    path: null,
    legacy: false,
    revision: null,
    roles: [],
    host: null,
    settings: null,
    error: null,
  };
  private readonly specJson = new Map<number, string>();

  constructor(
    private readonly root: string,
    private readonly warn: (message: string) => void,
    private readonly listedModels?: (
      kind: AgentKind,
      command: string,
    ) => readonly string[],
    /** Launch args and commands too; never for a page that may be shared. */
    private readonly withSettings = false,
  ) {}

  /** Refresh every run; returns the ids whose detail changed and whether the overview did. */
  private polling: Promise<unknown> = Promise.resolve();

  /**
   * Refresh every run; returns the ids whose detail changed and whether the
   * overview did. Calls never overlap: each run's reader keeps a byte offset
   * into its event log, and two reads from the same offset would add the same
   * events twice.
   */
  poll(): Promise<{ runs: string[]; overview: boolean }> {
    const next = this.polling.then(
      () => this.pollOnce(),
      () => this.pollOnce(),
    );
    this.polling = next.catch(() => undefined);
    return next;
  }

  private async pollOnce(): Promise<{ runs: string[]; overview: boolean }> {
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
    this.current = await currentRun(this.root).catch(() => null);
    this.rolesConfig = await readRoleConfig(
      this.root,
      usedModels(
        [...this.runs.values()].flatMap((run) => run.detail.lanes),
        [...this.runs.values()].flatMap((run) => run.snapshot.events),
      ),
      this.listedModels,
      this.withSettings,
    );
    return { runs: changed, overview: this.refreshOverview() };
  }

  /** Take a tracker poll; returns the specs whose detail changed and whether the overview did. */
  setTracker(snapshot: TrackerSnapshot): {
    specs: number[];
    overview: boolean;
  } {
    this.tracker = snapshot;
    const changed: number[] = [];
    for (const number of [...this.specJson.keys()]) {
      if (!snapshot.details.has(number)) {
        this.specJson.delete(number);
        changed.push(number);
      }
    }
    for (const [number, detail] of snapshot.details) {
      const json = JSON.stringify(detail);
      if (json !== this.specJson.get(number)) {
        this.specJson.set(number, json);
        changed.push(number);
      }
    }
    return { specs: changed, overview: this.refreshOverview() };
  }

  private refreshOverview(): boolean {
    const runs = sortRunSummaries(
      [...this.runs.values()].map((state) => state.detail.summary),
    );
    const project = basename(this.root);
    const { status, specs, loose, issues, details } = this.tracker;
    const tracking = buildTrackingBoard({
      runs,
      specs,
      issues,
      subIssues: subIssuesOf(details),
      repo: status.repo,
    });
    const comparable = JSON.stringify({
      current: this.current,
      runs,
      project,
      status,
      specs,
      loose,
      tracking,
      rolesConfig: this.rolesConfig,
    });
    const changed = comparable !== this.overviewJson;
    if (changed || !this.overview) {
      this.overviewJson = comparable;
      this.overview = {
        generated_at: new Date().toISOString(),
        project,
        current_run: this.current,
        runs,
        tracker: status,
        specs,
        loose,
        tracking,
        roles_config: this.rolesConfig,
      };
    }
    return changed;
  }

  spec(number: number): SpecDetail | null {
    return this.tracker.details.get(number) ?? null;
  }

  specJsonOf(number: number): string | null {
    return this.specJson.get(number) ?? null;
  }

  detail(id: string, until?: number): RunDetail | null {
    const state = this.runs.get(id);
    if (!state) return null;
    return until === undefined
      ? state.detail
      : buildRunDetail(state.snapshot, { until });
  }

  snapshot(id: string): RunSnapshot | null {
    return this.runs.get(id)?.snapshot ?? null;
  }

  /** The run's event log for offline replay in a static export; null for an unknown run. */
  replayLog(id: string): ReplayLog | null {
    const state = this.runs.get(id);
    return state ? replayLog(state.snapshot) : null;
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

/** A spec number from a path or query value: a positive integer, else null. */
function specNumber(value: string): number | null {
  if (!/^[1-9]\d{0,9}$/.test(value)) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : null;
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
  const { root, commonDir } = await projectPaths(options.root);
  const identity = {
    app: "fenrir-board",
    id: randomUUID(),
    pid: process.pid,
    root,
    build: options.build ?? (await boardBuild()),
    started_by: options.startedBy ?? "user",
  };
  const idle = new BoardIdle(options.root, options.idleMs);
  const pollMs = options.pollMs ?? 1000;
  const keepaliveMs = options.keepaliveMs ?? 15_000;
  const warned = new Set<string>();
  const warn = (message: string) => {
    if (warned.has(message)) return;
    warned.add(message);
    options.onWarning?.(message);
  };
  let stopped = false;
  const listings = new Map<
    string,
    { models: string[]; pending: boolean; retryAt: number }
  >();
  const listModels =
    options.listModels === undefined
      ? (_kind: AgentKind, command: string) =>
          createAgyAdapter(command).listModels?.(options.root) ??
          Promise.resolve([])
      : options.listModels;
  const listedModels = (
    kind: AgentKind,
    configuredCommand: string,
  ): string[] => {
    if (stopped || !listModels || !getAdapter(kind).listModels) return [];
    const command = isRelativeCommandPath(configuredCommand)
      ? resolve(options.root, configuredCommand)
      : configuredCommand;
    const key = JSON.stringify([kind, command]);
    let listing = listings.get(key);
    if (!listing) {
      listing = { models: [], pending: false, retryAt: 0 };
      listings.set(key, listing);
    }
    if (!listing.pending && Date.now() >= listing.retryAt) {
      listing.pending = true;
      const current = listing;
      // Do not await the vendor: neither startup nor a board poll depends on it.
      void Promise.resolve()
        .then(() => (stopped ? [] : listModels(kind, command)))
        .then((models) => z.array(modelNameSchema).parse(models))
        .then(
          (models) => {
            if (stopped) return;
            current.models = [...new Set(models)];
            current.pending = false;
            current.retryAt = Infinity;
          },
          (cause: unknown) => {
            if (stopped) return;
            current.models = [];
            current.pending = false;
            current.retryAt = Date.now() + 10 * 60_000;
            warn(
              `Cannot list models for ${kind} (${command}): ${cause instanceof Error ? cause.message : String(cause)}`,
            );
          },
        )
        .then(() => {
          if (!stopped) return refresh();
        })
        .catch((cause: unknown) => {
          if (!stopped)
            warn(
              `Model list refresh failed: ${cause instanceof Error ? cause.message : String(cause)}`,
            );
        });
    }
    return listing.models;
  };
  const state = new BoardState(options.root, warn, listedModels, true);
  const clients = new Set<Client>();
  let writeChain: Promise<void> = Promise.resolve();
  const writeToken = randomBytes(32).toString("hex");
  const project = projectKey(root);
  const page = renderBoardPage({
    writeToken,
    board: { id: identity.id, project },
  });
  let pageConnected = false;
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
    const patch = req.method === "PATCH";
    if (req.method !== "GET" && !head && !patch) {
      res.setHeader("Allow", "GET, HEAD");
      return error(res, 405, "Method not allowed.", head);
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
    let target: WriteTarget | null;
    try {
      target = configTarget(url.pathname);
    } catch (cause) {
      return error(res, 400, (cause as Error).message, head);
    }
    if (patch) {
      if (target === null) {
        res.setHeader("Allow", "GET, HEAD");
        return error(res, 405, "Method not allowed.", head);
      }
      res.setHeader("Allow", "PATCH");
      // Writes run one at a time, so two pages cannot interleave read and replace.
      const section = target;
      // A failed write never blocks the ones after it.
      writeChain = writeChain
        .then(() => patchConfig(req, res, section))
        .catch(() => undefined);
      return;
    }
    if (url.pathname === "/") {
      res.writeHead(200, pageHeaders);
      return res.end(head ? undefined : page);
    }
    if (url.pathname === "/api/overview") {
      return send(res, 200, JSON.stringify(state.overview), head);
    }
    if (url.pathname === "/api/board") {
      return send(res, 200, JSON.stringify(identity), head);
    }
    if (url.pathname === "/api/pages") {
      return send(res, 200, JSON.stringify({ connected: pageConnected }), head);
    }
    if (url.pathname === "/api/events") {
      const from = url.searchParams.get("project");
      // A page of another project, whose board had this port before. A broken
      // connection keeps it trying until that board is back; an error would not.
      if (from !== null && from !== project) return void req.socket.destroy();
      return stream(
        req,
        res,
        url.searchParams.get("run"),
        url.searchParams.get("spec"),
        head,
      );
    }
    if (parts[0] === "api" && parts[1] === "specs" && parts.length === 3) {
      const number = specNumber(parts[2] ?? "");
      if (number === null) return error(res, 400, "Invalid spec number.", head);
      const detail = state.spec(number);
      if (!detail) return error(res, 404, `Unknown spec #${number}.`, head);
      return send(res, 200, JSON.stringify(detail), head);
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
      if (parts.length === 4 && parts[3] === "message") {
        return void runMessage(res, id, url.searchParams, head);
      }
    }
    return error(res, 404, "Not found.", head);
  };

  /** Re-read the project and push what changed to every open page. */
  const refresh = async (): Promise<void> => {
    if (stopped) return;
    const changed = await state.poll();
    if (stopped) return;
    for (const client of clients) {
      if (changed.overview)
        event(client, "overview", JSON.stringify(state.overview));
      if (client.run && changed.runs.includes(client.run)) {
        const json = state.json(client.run);
        if (json) event(client, "run", json);
      }
    }
  };

  /** Update a role, the managed host or one of the listed settings (ADR 0007). */
  const patchConfig = async (
    req: IncomingMessage,
    res: ServerResponse,
    target: WriteTarget,
  ): Promise<void> => {
    const reply = (status: number, body: unknown) => {
      if (!res.headersSent) send(res, status, JSON.stringify(body), false);
    };
    try {
      checkWriteRequest(req, writeToken);
      const body = await readBody(req);
      if (target.kind === "settings") {
        const { change, revision } = parseSettingsBody(body);
        await editSettings(options.root, change, {
          expectedRevision: revision,
        });
      } else {
        const { change, revision } = parseChangeBody(body);
        if (target.kind === "host" && Object.hasOwn(change, "home"))
          throw new WriteRequestError(400, "The host does not support home.");
        await editConfig(options.root, target, change, {
          expectedRevision: revision,
        });
      }
      await refresh();
      reply(200, { roles_config: state.overview?.roles_config });
    } catch (cause) {
      if (cause instanceof WriteRequestError)
        return reply(cause.status, { error: cause.message });
      if (cause instanceof ConfigEditError) {
        // The page reloads from the file as it is now, and so do other pages.
        await refresh().catch(() => undefined);
        return reply(cause.status, {
          error: cause.message,
          code: cause.code,
          roles_config: state.overview?.roles_config,
        });
      }
      try {
        warn(
          `Cannot update config for ${target.kind === "role" ? `role "${target.role}"` : target.kind}: ${cause instanceof Error ? cause.message : String(cause)}`,
        );
      } finally {
        reply(500, { error: "The config could not be updated." });
      }
    }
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

  /** One side of an agent attempt; the run's records name the file (ADR 0008). */
  const runMessage = async (
    res: ServerResponse,
    id: string,
    query: URLSearchParams,
    head: boolean,
  ) => {
    const agent = query.get("agent") ?? "";
    const attempt = Number(query.get("attempt"));
    const side = query.get("side");
    if (
      !isValidId(agent) ||
      !Number.isSafeInteger(attempt) ||
      attempt < 1 ||
      (side !== "sent" && side !== "reply")
    ) {
      return error(
        res,
        400,
        "agent, attempt and side=sent|reply are required.",
        head,
      );
    }
    const snapshot = state.snapshot(id);
    if (!snapshot) return error(res, 404, `Unknown run "${id}".`, head);
    try {
      const text = await readMessage(
        options.root,
        snapshot,
        agent,
        attempt,
        side,
      );
      send(res, 200, JSON.stringify(text), head);
    } catch (cause) {
      if (cause instanceof BoardFileError) {
        return error(res, cause.status, cause.message, head);
      }
      warn(
        `Cannot read a message of ${agent}: ${cause instanceof Error ? cause.message : String(cause)}`,
      );
      error(res, 500, "The message could not be read.", head);
    }
  };

  const stream = (
    req: IncomingMessage,
    res: ServerResponse,
    run: string | null,
    spec: string | null,
    head: boolean,
  ) => {
    if (run !== null && spec !== null) {
      return error(res, 400, "Pass run or spec, not both.", head);
    }
    let selected: string | null = null;
    if (run !== null) {
      try {
        selected = validateId(run);
      } catch {
        return error(res, 400, "Invalid run id.", head);
      }
    }
    const specSelected = spec === null ? null : specNumber(spec);
    if (spec !== null && specSelected === null) {
      return error(res, 400, "Invalid spec number.", head);
    }
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store",
      Connection: "keep-alive",
      "X-Content-Type-Options": "nosniff",
    });
    // HEAD gets the headers only, never a stream.
    if (head) return res.end();
    const client: Client = { res, run: selected, spec: specSelected };
    clients.add(client);
    pageConnected = true;
    idle.pageConnected();
    wakeTracker();
    const drop = () => clients.delete(client);
    req.on("close", drop);
    res.on("close", drop);
    res.on("error", drop);
    write(client, `retry: ${pageRetryMs}\n\n`);
    event(client, "board", JSON.stringify(identity.id));
    event(client, "overview", JSON.stringify(state.overview));
    const json = selected ? state.json(selected) : null;
    if (json) event(client, "run", json);
    const specJson =
      specSelected === null ? null : state.specJsonOf(specSelected);
    if (specJson) event(client, "spec", specJson);
  };

  // GitHub is polled only while a page is connected: first when one connects,
  // then every trackerPollMs until the last one leaves.
  const tracker =
    options.tracker === undefined
      ? new GitHubTracker(options.root)
      : options.tracker;
  const trackerPollMs = options.trackerPollMs ?? 30_000;
  let trackerTimer: NodeJS.Timeout | undefined;
  let trackerBusy = false;
  const trackerTick = async () => {
    trackerTimer = undefined;
    if (!tracker || stopped || clients.size === 0) return;
    trackerBusy = true;
    let snapshot: TrackerSnapshot | null = null;
    try {
      snapshot = await tracker.poll();
      const changed = state.setTracker(snapshot);
      for (const client of clients) {
        if (changed.overview)
          event(client, "overview", JSON.stringify(state.overview));
        if (client.spec !== null && changed.specs.includes(client.spec)) {
          const json = state.specJsonOf(client.spec);
          if (json) event(client, "spec", json);
        }
      }
    } catch (cause) {
      warn(
        `Spec refresh failed: ${cause instanceof Error ? cause.message : String(cause)}`,
      );
    } finally {
      trackerBusy = false;
    }
    // Without a GitHub remote nothing can change while the board runs.
    if (snapshot?.status.state === "not-github") return;
    if (!stopped && clients.size > 0) {
      trackerTimer = setTimeout(trackerTick, trackerPollMs);
    }
  };
  /** Starts polling when the first page connects; a running loop is left alone. */
  const wakeTracker = () => {
    if (!tracker || trackerBusy || trackerTimer) return;
    if (state.overview?.tracker.state === "not-github") return;
    trackerTimer = setTimeout(trackerTick, 0);
  };

  await state.poll();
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

  try {
    await atomicWrite(
      boardRecordPath(commonDir),
      JSON.stringify({ id: identity.id, pid: identity.pid, port }),
    );
  } catch (cause) {
    stopped = true;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    throw cause;
  }

  let timer: NodeJS.Timeout | undefined;
  const tick = async () => {
    try {
      await refresh();
    } catch (cause) {
      warn(
        `Board refresh failed: ${cause instanceof Error ? cause.message : String(cause)}`,
      );
    }
    try {
      if (
        identity.started_by === "auto" &&
        (await idle.expired(clients.size))
      ) {
        await close();
        options.onIdle?.();
      }
    } catch (cause) {
      warn(
        `Board idle check failed: ${cause instanceof Error ? cause.message : String(cause)}`,
      );
    }
    if (!stopped) timer = setTimeout(tick, pollMs);
  };
  timer = setTimeout(tick, pollMs);
  const keepalive = setInterval(() => {
    for (const client of clients) write(client, ": keepalive\n\n");
  }, keepaliveMs);

  let closing: Promise<void> | undefined;
  const close = (): Promise<void> => {
    closing ??= (async () => {
      stopped = true;
      clearTimeout(timer);
      clearTimeout(trackerTimer);
      clearInterval(keepalive);
      for (const client of clients) client.res.end();
      clients.clear();
      try {
        // Keep answering identity requests until record cleanup finishes. A
        // starter can only replace us once no delayed removal can delete it.
        await removeBoardRecord(commonDir, identity.id);
      } finally {
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    })();
    return closing;
  };
  return {
    url: `http://127.0.0.1:${port}/`,
    port,
    close,
  };
}
