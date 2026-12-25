import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

it("finishes", () => {
  writeFileSync(join(process.env.FENRIR_FIXTURE_STATE, "passed"), "done");
  expect(true).toBe(true);
});
