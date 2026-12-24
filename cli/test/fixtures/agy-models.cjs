#!/usr/bin/env node
const { readFileSync, writeFileSync } = require("node:fs");

if (JSON.stringify(process.argv.slice(2)) !== '["models"]') process.exit(2);
const mode = readFileSync("mode", "utf8");
process.stdin.resume();
process.stdin.on("end", () => {
  if (mode === "fail") {
    console.error("listing failed");
    process.exitCode = 1;
  } else if (mode === "overflow") {
    process.stdout.write("x".repeat(2 * 1024 * 1024));
  } else if (mode === "hang") {
    writeFileSync("pid", String(process.pid));
    process.on("SIGTERM", () => {});
    setInterval(() => {}, 1000);
  } else {
    console.error("Fetching available models...");
    console.log("gemini-4-neon-high\tGemini Neon (High)");
    console.log("gemini-pro-orchestrator\tOrchestrator (Carbon)");
  }
});
