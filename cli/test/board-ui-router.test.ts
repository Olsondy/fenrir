import { describe, expect, it } from "vitest";
import { parseHash, routeHash } from "../board-ui/lib/router.js";

describe("board routes", () => {
  it("validates and round trips routes", () => {
    for (const route of [
      { kind: "home" } as const,
      { kind: "run", id: "alpha_1-x" } as const,
      { kind: "spec", number: 123 } as const,
    ])
      expect(parseHash(routeHash(route))).toEqual(route);
    for (const hash of [
      "",
      "#board",
      "#unfiled",
      "#run=%",
      "#run=../x",
      "#run=_abc",
      `#run=${"a".repeat(129)}`,
      "#spec=0",
      "#spec=01",
      "#spec=12345678901",
    ])
      expect(parseHash(hash)).toEqual({ kind: "home" });
    expect(parseHash("#run=%61bc")).toEqual({ kind: "run", id: "abc" });
  });
});
