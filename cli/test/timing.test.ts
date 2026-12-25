import { readdir, readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import {
  hookTimeoutMs,
  longTestTimeoutMs,
  testTimeoutMs,
  within,
  withinSeconds,
} from "./helpers/timing.js";

describe("test time budgets", () => {
  it("derives waits and whole seconds below the test budget", () => {
    expect(testTimeoutMs).toBe(30_000);
    expect(hookTimeoutMs).toBe(30_000);
    expect(within(0.5)).toBe(15_000);
    expect(withinSeconds(0.5)).toBe("15");
    expect(withinSeconds(0.99)).toBe("29");
    expect(withinSeconds(0.01)).toBe("1");
  });

  it.each([0, 1, -0.5, 1.5, NaN, Infinity, -Infinity])(
    "rejects an invalid budget fraction %s",
    (fraction) => {
      expect(() => within(fraction)).toThrow(RangeError);
      expect(() => withinSeconds(fraction)).toThrow(RangeError);
    },
  );

  it("derives longer waits from an explicit budget", () => {
    expect(longTestTimeoutMs).toBe(3 * testTimeoutMs);
    expect(within(0.8, longTestTimeoutMs)).toBe(72_000);
    expect(withinSeconds(0.8, longTestTimeoutMs)).toBe("72");
    expect(withinSeconds(0.0001, longTestTimeoutMs)).toBe("1");
    expect(() => within(1, longTestTimeoutMs)).toThrow(RangeError);
    expect(() => withinSeconds(0, longTestTimeoutMs)).toThrow(RangeError);
  });

  it("derives every test wait from the shared budget", async () => {
    const directory = new URL("./", import.meta.url);
    const files = (await readdir(directory)).filter((file) =>
      file.endsWith(".test.ts"),
    );
    const violations: string[] = [];
    for (const file of files) {
      const source = await readFile(new URL(file, directory), "utf8");
      // A number literal used as a `timeout` option, added to `Date.now()`
      // as a deadline, or passed as the test timeout after the test body.
      for (const match of source.matchAll(
        /\btimeout\s*:\s*[+-]?\s*(?:\d|\.\d)|\bDate\.now\(\s*\)\s*\+\s*[+-]?\s*(?:\d|\.\d)|\}\s*,\s*[+-]?\s*(?:\d|\.\d)[\d_.]*\s*,?\s*\)/g,
      )) {
        const line = source.slice(0, match.index).split("\n").length;
        violations.push(
          `${file}:${line} uses a literal wait; derive waits from test/helpers/timing.ts`,
        );
      }
    }
    expect(violations, violations.join("\n")).toEqual([]);
  });
});
