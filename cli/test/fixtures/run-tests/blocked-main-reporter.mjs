import { writeFileSync } from "node:fs";
import { join } from "node:path";

export default class BlockedMainReporter {
  onTestRunEnd() {
    writeFileSync(
      join(process.env.FENRIR_FIXTURE_STATE, "main-blocked"),
      "ready",
    );
    while (true) {
      // The watchdog must remain effective when Vitest's main thread is blocked.
    }
  }
}
