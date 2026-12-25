import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "vitest";

describe("waiting suite", () => {
  it("waits forever", async () => {
    writeFileSync(
      join(process.env.FENRIR_FIXTURE_STATE, "waiting.pid"),
      String(process.pid),
    );
    await new Promise(() => {});
  });
});
