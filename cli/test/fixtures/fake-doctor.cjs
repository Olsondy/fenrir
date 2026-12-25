#!/usr/bin/env node
const { appendFileSync } = require("node:fs");
const { basename } = require("node:path");

const kind = basename(__filename, ".cjs").split(" ")[0];
const args = process.argv.slice(2);
const scenario = JSON.parse(process.env.FENRIR_DOCTOR_SCENARIO || "{}");
appendFileSync(
  process.env.FENRIR_DOCTOR_CALLS,
  `${JSON.stringify({ kind, args, cwd: process.cwd(), ...(scenario.recordHomes ? { home: kind === "codex" ? process.env.CODEX_HOME : process.env.CLAUDE_CONFIG_DIR, prompt: process.env.GH_PROMPT_DISABLED } : {}) })}\n`,
);

if (args.length === 1 && args[0] === "--version" && kind !== "gh") {
  if (scenario.brokenVersion === kind) process.exit(126);
  if (scenario.malformedVersion === kind) {
    console.log("unrecognized version");
    process.exit(0);
  }
  const versions = { claude: "2.1.332", codex: "0.171.0", agy: "1.5.18" };
  console.log(`${kind} ${scenario.versions?.[kind] || versions[kind]}`);
} else if (
  args.length === 2 &&
  args[1] === "status" &&
  ((kind === "codex" && args[0] === "login") ||
    ((kind === "claude" || kind === "gh") && args[0] === "auth"))
) {
  if (scenario.failedAuth === kind) {
    console.error("private-auth-diagnostic-should-not-be-printed");
    process.exit(1);
  }
  console.log("private-status-output-should-not-be-printed");
} else {
  console.error("Unexpected command: fake only permits non-billing probes");
  process.exit(90);
}
