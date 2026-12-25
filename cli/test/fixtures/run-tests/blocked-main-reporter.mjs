import { writeFileSync } from "node:fs";
import { join } from "node:path";
import DescendantReporter from "./descendant-reporter.mjs";

export default class BlockedMainReporter {
  async onTestRunEnd() {
    await new DescendantReporter().onTestRunEnd();
    writeFileSync(
      join(process.env.FENRIR_FIXTURE_STATE, "main-blocked"),
      "ready",
    );
    while (true) {
      // The watchdog must remain effective when Vitest's main thread is blocked.
    }
  }
}
