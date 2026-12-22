// Bundled by the board UI too: no Node runtime imports.
import type { RunSnapshot } from "./types.js";

/** Drops the agent's worktree and main checkout from paths inside a text. */
export function relativeText(
  text: string,
  worktree: string | undefined,
): string {
  if (!worktree) return text;
  const windows =
    /^[a-z]:[\\/]|^\\\\/i.test(worktree) || worktree.includes("\\");
  const normalized = worktree.replace(/\\/g, "/").replace(/\/$/, "");
  const index = (windows ? normalized.toLowerCase() : normalized).indexOf(
    "/.worktree/",
  );
  const roots =
    index === -1 ? [normalized] : [normalized, normalized.slice(0, index)];
  return roots.reduce((value, root) => {
    const escaped = root
      .split("/")
      .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join("[\\\\/]");
    return value.replace(
      new RegExp(`${escaped}[\\\\/]`, windows ? "gi" : "g"),
      "",
    );
  }, text);
}

/** The worktree of the agent an event belongs to, from `run.json`. */
export function agentWorktree(
  snapshot: Pick<RunSnapshot, "run">,
  agent: string,
): string | undefined {
  return snapshot.run?.agents.find((entry) => entry.name === agent)?.worktree;
}
