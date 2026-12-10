import type { BoardTask } from "../../src/board/types.js";
import { GEO } from "./layout.js";

export const MIN_GRAPH_SCALE = 0.75;

export function computeGraphScale(
  graphWidth: number,
  containerWidth: number,
  minScale = MIN_GRAPH_SCALE,
): number {
  if (graphWidth <= 0 || containerWidth <= 0) return 1;
  return Math.min(1, Math.max(minScale, containerWidth / graphWidth));
}
export function findLiveScrollTarget(
  tasks: readonly BoardTask[],
  pos: ReadonlyMap<string, { x: number; y: number }>,
  scale: number,
  containerWidth: number,
  graphWidth: number,
): number | null {
  const overflow = graphWidth * scale - containerWidth;
  if (overflow <= 0) return null;
  for (const status of ["waiting-user", "running", "rework", "checking"]) {
    const task = tasks.find((item) => item.status === status);
    if (task) {
      const point = pos.get(task.id);
      return point
        ? Math.max(
            0,
            Math.min(
              overflow,
              (point.x + GEO.W / 2) * scale - containerWidth / 2,
            ),
          )
        : null;
    }
  }
  return null;
}
