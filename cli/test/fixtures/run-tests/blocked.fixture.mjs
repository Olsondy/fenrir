import { writeFileSync } from "node:fs";
import { join } from "node:path";

writeFileSync(
  join(process.env.FENRIR_FIXTURE_STATE, "blocked.pid"),
  String(process.pid),
);
while (true) {
  // Block collection as well as the worker's own timeout handling.
}
