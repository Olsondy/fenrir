/// <reference types="node" />
import { useEffect, useState } from "preact/hooks";
import type {
  BoardOverview,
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
}
export type BoardMessageIn =
  | { type: "overview"; data: BoardOverview; route: BoardRoute }
  | { type: "run"; data: RunDetail }
  | { type: "spec"; data: SpecDetail }
  | { type: "online" | "offline" }
  | { type: "snapshot"; data: BoardSnapshot; route: BoardRoute };
export interface BoardSnapshot {
  overview: BoardOverview;
  runs: Record<string, RunDetail>;
  specs: Record<number, SpecDetail>;
}
const empty: BoardDataState = {
  overview: null,
  runDetail: null,
  specDetail: null,
  online: false,
  seen: false,
  liveTick: 0,
  isSnapshot: false,
};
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
    const snapshot = document.getElementById("fenrir-snapshot");
    if (snapshot) {
      try {
        setState(
          reduceBoard(empty, {
            type: "snapshot",
            data: JSON.parse(snapshot.textContent || ""),
            route,
          }),
        );
      } catch {
        setState({ ...empty, isSnapshot: true });
      }
      return;
    }
    setState(empty);
    const query =
      route.kind === "run"
        ? `?run=${encodeURIComponent(route.id)}`
        : route.kind === "spec"
          ? `?spec=${route.number}`
          : "";
    const source = new EventSource(`/api/events${query}`);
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
export function useNow(active: boolean): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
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
  }, [active]);
  return now;
}
