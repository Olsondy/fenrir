import { describe, expect, it } from "vitest";
import { usagePair } from "../board-ui/lib/format.js";
import { spaceOwnedByTarget } from "../board-ui/lib/keys.js";

/** A stand-in element: closest() matches when the selector names its kind. */
const element = (matches: boolean) => ({
  closest: (selector: string) => (matches && selector ? {} : null),
});

describe("page shortcuts", () => {
  it("leaves Space to controls, links, dialogs and handled presses", () => {
    expect(spaceOwnedByTarget(element(true), false)).toBe(true);
    expect(spaceOwnedByTarget(element(false), true)).toBe(true);
    expect(spaceOwnedByTarget(element(false), false)).toBe(false);
    expect(spaceOwnedByTarget(null, false)).toBe(false);
  });

  it("names the controls that own Space", () => {
    const seen: string[] = [];
    spaceOwnedByTarget(
      {
        closest: (selector: string) => {
          seen.push(selector);
          return null;
        },
      },
      false,
    );
    for (const owner of [
      "button",
      "a[href]",
      '[role="button"]',
      '[role="link"]',
      '[role="dialog"]',
      "input",
      "select",
      "textarea",
    ]) {
      expect(seen[0]).toContain(owner);
    }
  });
});

describe("usage on cards", () => {
  it("shows a dash for a count the vendor did not report", () => {
    expect(usagePair({ input_tokens: 1500, output_tokens: 20 })).toBe(
      "↑2k ↓20",
    );
    expect(usagePair({ input_tokens: 1500 })).toBe("↑2k ↓–");
    expect(usagePair({ output_tokens: 0 })).toBe("↑– ↓0");
  });
});
