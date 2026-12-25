const { existsSync } = require("node:fs");
const { join } = require("node:path");

process.stdout.write("descendant stdout ready\n");
process.stderr.write("descendant stderr ready\n");
process.send("ready");
setInterval(() => {
  if (existsSync(join(process.env.FENRIR_FIXTURE_STATE, "stop-descendant"))) {
    process.exit(0);
  }
}, Number(process.env.FENRIR_FIXTURE_POLL_MS));
// A last-resort deadline also covers a test runner that is forcibly interrupted.
setTimeout(() => process.exit(0), Number(process.env.FENRIR_FIXTURE_BUDGET_MS));
