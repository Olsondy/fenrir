import { describe, expect, it } from "vitest";
import { initialRoute, parseHash, routeHash } from "../board-ui/lib/router.js";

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

  it("selects a task of a run and a ticket of a spec", () => {
    for (const [route, hash] of [
      [
        { kind: "run", id: "alpha", task: "beds & paths" },
        "beds%20%26%20paths",
      ],
      [{ kind: "spec", number: 12, task: "#13" }, "%2313"],
    ] as const) {
      expect(routeHash(route)).toMatch(new RegExp(`&task=${hash}$`));
      expect(parseHash(routeHash(route))).toEqual(route);
    }
    for (const hash of ["#run=alpha&task=%", "#run=alpha&task=%E4"])
      expect(parseHash(hash)).toEqual({ kind: "run", id: "alpha" });
    for (const hash of [
      "#run=alpha&task=",
      "#run=alpha&other=x",
      "#run=alpha&task=a&task=b",
      "#spec=0&task=%2313",
    ])
      expect(parseHash(hash)).toEqual({ kind: "home" });
  });

  it("opens a static export on its start page only without a hash", () => {
    const start = { kind: "run", id: "demo" } as const;
    expect(initialRoute("file:///tmp/board.html", start)).toEqual(start);
    expect(initialRoute("file:///tmp/board.html")).toEqual({ kind: "home" });
    expect(initialRoute("file:///tmp/board.html#", start)).toEqual({
      kind: "home",
    });
    expect(initialRoute("file:///tmp/board.html#spec=7", start)).toEqual({
      kind: "spec",
      number: 7,
    });
    expect(initialRoute("http://127.0.0.1:4317/#run=r1")).toEqual({
      kind: "run",
      id: "r1",
    });
  });
});
