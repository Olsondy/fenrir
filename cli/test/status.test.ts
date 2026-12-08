import { describe, expect, it } from "vitest";
import { usageLine } from "../src/commands/status.js";

describe("status usage line", () => {
  it("prints input, output and cost", () => {
    expect(
      usageLine({
        input_tokens: 1500,
        output_tokens: 20,
        cost: { amount: 0.5, currency: "USD" },
      }),
    ).toEqual(["Usage: in 2k out 20, 0.50 USD"]);
  });

  it("prints nothing when no printable usage was reported", () => {
    expect(usageLine(null)).toEqual([]);
    expect(usageLine({ cached_input_tokens: 5, reasoning_tokens: 2 })).toEqual(
      [],
    );
  });
});
