import type { AgentLane } from "../../src/board/types.js";
import type { TokenUsage } from "../../src/events/schema.js";

export const DOCK_STORAGE_KEY = "fenrir-board-dock";

export interface DockState {
  open: boolean;
  userOpen: boolean;
  autoOpened: boolean;
  selectedTaskId: string | null;
}
export interface LaneTotals {
  live: number;
  total: number;
  input_tokens: number | undefined;
  output_tokens: number | undefined;
  cost: { amount: number; currency: string } | undefined;
}
export interface ContextMeter {
  used: number;
  size: number;
  percent: number;
}

export function readDockPref(storage?: Pick<Storage, "getItem">): boolean {
  try {
    return (
      (storage ?? globalThis.localStorage).getItem(DOCK_STORAGE_KEY) === "true"
    );
  } catch {
    return false;
  }
}
export function writeDockPref(
  open: boolean,
  storage?: Pick<Storage, "setItem">,
): void {
  try {
    (storage ?? globalThis.localStorage).setItem(
      DOCK_STORAGE_KEY,
      String(open),
    );
  } catch {
    // Storage may be unavailable or disabled.
  }
}
export function initialDockState(userOpen: boolean): DockState {
  return { open: userOpen, userOpen, autoOpened: false, selectedTaskId: null };
}
export function dockSelectTask(state: DockState, taskId: string): DockState {
  return {
    ...state,
    open: true,
    autoOpened: state.open ? state.autoOpened : true,
    selectedTaskId: taskId,
  };
}
export function dockCloseTask(state: DockState): DockState {
  return {
    ...state,
    selectedTaskId: null,
    open: state.autoOpened ? false : state.open,
    autoOpened: false,
  };
}
export function dockSetOpen(state: DockState, open: boolean): DockState {
  return { ...state, open, userOpen: open, autoOpened: false };
}
export function isLiveLane(lane: Pick<AgentLane, "status">): boolean {
  return lane.status === "running" || lane.status === "starting";
}
export function sortLanes(lanes: readonly AgentLane[]): AgentLane[] {
  return lanes
    .map((lane, index) => ({ lane, index }))
    .sort(
      (a, b) =>
        Number(isLiveLane(b.lane)) - Number(isLiveLane(a.lane)) ||
        (b.lane.started_at ?? b.lane.dispatched_at).localeCompare(
          a.lane.started_at ?? a.lane.dispatched_at,
        ) ||
        b.index - a.index,
    )
    .map(({ lane }) => lane);
}
export function summarizeLanes(lanes: readonly AgentLane[]): LaneTotals {
  let input: number | undefined;
  let output: number | undefined;
  let cost: LaneTotals["cost"];
  let mixed = false;
  for (const lane of lanes) {
    const usage = lane.usage;
    if (usage?.input_tokens !== undefined)
      input = (input ?? 0) + usage.input_tokens;
    if (usage?.output_tokens !== undefined)
      output = (output ?? 0) + usage.output_tokens;
    if (usage?.cost) {
      if (cost && cost.currency !== usage.cost.currency) mixed = true;
      else
        cost = {
          amount: (cost?.amount ?? 0) + usage.cost.amount,
          currency: usage.cost.currency,
        };
    }
  }
  return {
    live: lanes.filter(isLiveLane).length,
    total: lanes.length,
    input_tokens: input,
    output_tokens: output,
    cost: mixed ? undefined : cost,
  };
}
export function contextMeter(usage: TokenUsage | null): ContextMeter | null {
  const used = usage?.context_used,
    size = usage?.context_size;
  if (used === undefined || size === undefined || size <= 0) return null;
  return {
    used,
    size,
    percent: Math.max(0, Math.min(100, Math.round((used / size) * 100))),
  };
}
