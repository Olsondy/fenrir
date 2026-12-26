/// <reference types="node" />
import { useEffect, useState } from "preact/hooks";
import type {
  BoardOverview,
  BoardSnapshot,
  ReplayLog,
  RunDetail,
  SpecDetail,
} from "../../src/board/types.js";
import type { BoardRoute } from "./router.js";
export interface BoardDataState {
  overview: BoardOverview | null;
  runDetail: RunDetail | null;
  specDetail: SpecDetail | null;
  online: boolean;
  seen: boolean;
  liveTick: number;
  isSnapshot: boolean;
  /** A static export's event logs for offline replay, keyed by run id. */
  replays: Record<string, ReplayLog>;
}
export type BoardMessageIn =
  | { type: "overview"; data: BoardOverview; route: BoardRoute }
  | { type: "run"; data: RunDetail }
  | { type: "spec"; data: SpecDetail }
  | { type: "online" | "offline" }
  | { type: "snapshot"; data: BoardSnapshot; route: BoardRoute };
const empty: BoardDataState = {
  overview: null,
  runDetail: null,
  specDetail: null,
  online: false,
  seen: false,
  liveTick: 0,
  isSnapshot: false,
  replays: {},
};
let cached: { snapshot: BoardSnapshot | null } | undefined;
/** The data a static export embeds, read once; null on the live board or when it cannot be read. */
export function readSnapshot(): BoardSnapshot | null {
  if (cached) return cached.snapshot;
  const element =
    typeof document === "undefined"
      ? null
      : document.getElementById("fenrir-snapshot");
  let snapshot: BoardSnapshot | null = null;
  if (element) {
    try {
      snapshot = JSON.parse(element.textContent || "") as BoardSnapshot;
    } catch {
      snapshot = null;
    }
  }
  cached = { snapshot };
  return snapshot;
}
/** Whether the page is a static export, readable or not. */
function isStaticPage(): boolean {
  return (
    typeof document !== "undefined" &&
    document.getElementById("fenrir-snapshot") !== null
  );
}
/** The board that served this page; null for a static export. */
function servedBy(): { id: string; project: string } | null {
  const meta = document.querySelector<HTMLMetaElement>(
    'meta[name="fenrir-board"]',
  );
  return meta
    ? { id: meta.content, project: meta.dataset.project ?? "" }
    : null;
}
/** The moment a static export was taken, in ms; null on the live board. */
export function snapshotTime(): number | null {
  const at = readSnapshot()?.overview.generated_at;
  const ms = at === undefined ? Number.NaN : Date.parse(at);
  return Number.isNaN(ms) ? null : ms;
}
function exists(overview: BoardOverview, route: BoardRoute): boolean {
  return route.kind === "run"
    ? overview.runs.some((r) => r.id === route.id)
    : route.kind === "spec"
      ? overview.specs.some((s) => s.number === route.number)
      : false;
}
export function reduceBoard(
  state: BoardDataState,
  message: BoardMessageIn,
): BoardDataState {
  switch (message.type) {
    case "overview":
      return {
        ...state,
        overview: message.data,
        seen: state.seen || exists(message.data, message.route),
      };
    case "run":
      return {
        ...state,
        runDetail: message.data,
        liveTick: state.liveTick + 1,
      };
    case "spec":
      return {
        ...state,
        specDetail: message.data,
        liveTick: state.liveTick + 1,
      };
    case "online":
      return { ...state, online: true };
    case "offline":
      return { ...state, online: false };
    case "snapshot":
      return {
        ...empty,
        isSnapshot: true,
        replays: message.data.replays ?? {},
        overview: message.data.overview,
        seen: exists(message.data.overview, message.route),
        runDetail:
          message.route.kind === "run"
            ? (message.data.runs[message.route.id] ?? null)
            : null,
        specDetail:
          message.route.kind === "spec"
            ? (message.data.specs[message.route.number] ?? null)
            : null,
      };
  }
}
export function useBoardData(route: BoardRoute): BoardDataState {
  const [state, setState] = useState<BoardDataState>(empty);
  const key =
    route.kind === "run"
      ? route.id
      : route.kind === "spec"
        ? String(route.number)
        : "";
  useEffect(() => {
    if (isStaticPage()) {
      const snapshot = readSnapshot();
      setState(
        snapshot
          ? reduceBoard(empty, { type: "snapshot", data: snapshot, route })
          : { ...empty, isSnapshot: true },
      );
      return;
    }
    setState(empty);
    const board = servedBy();
    const query = new URLSearchParams();
    if (route.kind === "run") query.set("run", route.id);
    else if (route.kind === "spec") query.set("spec", String(route.number));
    if (board) query.set("project", board.project);
    const source = new EventSource(`/api/events?${query}`);
    // Another process answers: this page's code and write token are of the old one.
    source.addEventListener("board", (e: MessageEvent<string>) => {
      if (board && JSON.parse(e.data) !== board.id) location.reload();
    });
    source.addEventListener("open", () =>
      setState((s) => reduceBoard(s, { type: "online" })),
    );
    source.addEventListener("error", () =>
      setState((s) => reduceBoard(s, { type: "offline" })),
    );
    source.addEventListener("overview", (e: MessageEvent<string>) =>
      setState((s) =>
        reduceBoard(s, { type: "overview", data: JSON.parse(e.data), route }),
      ),
    );
    source.addEventListener("run", (e: MessageEvent<string>) => {
      const data: RunDetail = JSON.parse(e.data);
      if (route.kind === "run" && data.summary.id === route.id)
        setState((s) => reduceBoard(s, { type: "run", data }));
    });
    source.addEventListener("spec", (e: MessageEvent<string>) => {
      const data: SpecDetail = JSON.parse(e.data);
      if (route.kind === "spec" && data.spec.number === route.number)
        setState((s) => reduceBoard(s, { type: "spec", data }));
    });
    return () => source.close();
  }, [route.kind, key]);
  return state;
}
/** The current time, ticking each second while active; a static export stays at its export time. */
export function useNow(active: boolean): number {
  const frozen = snapshotTime();
  const [now, setNow] = useState(() => frozen ?? Date.now());
  useEffect(() => {
    if (frozen !== null) return;
    let timer: ReturnType<typeof setInterval> | undefined;
    const update = () => {
      if (timer) clearInterval(timer);
      timer = undefined;
      if (active && !document.hidden) {
        setNow(Date.now());
        timer = setInterval(() => setNow(Date.now()), 1000);
      }
    };
    document.addEventListener("visibilitychange", update);
    update();
    return () => {
      document.removeEventListener("visibilitychange", update);
      if (timer) clearInterval(timer);
    };
  }, [active, frozen]);
  return frozen ?? now;
}
