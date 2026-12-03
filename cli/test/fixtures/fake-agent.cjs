#!/usr/bin/env node
// A deterministic adapter transport; never invokes a vendor CLI.
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
const option = (name) =>
  args.find((arg) => arg.startsWith(`${name}=`))?.slice(name.length + 1);
const kind = args.includes("exec")
  ? "codex"
  : args.includes("--verbose")
    ? "claude"
    : "agy";
const session = "fake-session";
const receipt = { args, kind, cwd: process.cwd() };
fs.writeFileSync(
  path.join(process.cwd(), "receipt.json"),
  JSON.stringify(receipt),
);
process.stderr.write("fake stderr\n");
const emit = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
if (!args.includes("--fake-no-session")) {
  if (kind === "codex") emit({ type: "thread.started", thread_id: session });
  if (kind === "claude") emit({ type: "system", session_id: session });
}
const gate = option("--fake-gate");
const started = Date.now();
const interval = setInterval(() => {
  if (gate && !fs.existsSync(gate) && Date.now() - started < 60_000) return;
  clearInterval(interval);
  if (args.includes("--fake-signal")) {
    process.kill(process.pid, "SIGTERM");
    return;
  }
  if (args.includes("--fake-malformed")) {
    process.stdout.write("not a terminal success record\n");
    return;
  }
  const message =
    args.includes("resume") ||
    args.includes("--resume") ||
    args.includes("--conversation")
      ? "resumed"
      : "completed";
  if (kind === "codex") {
    fs.writeFileSync(args[args.indexOf("-o") + 1], message);
    emit({
      type: "item.completed",
      item: { type: "agent_message", text: message },
    });
    emit({ type: "turn.completed" });
  } else if (kind === "claude") {
    emit({
      type: "result",
      subtype: "success",
      is_error: false,
      result: message,
    });
  } else {
    emit({
      status: "SUCCESS",
      response: message,
      ...(args.includes("--fake-no-session")
        ? {}
        : { conversation_id: session }),
    });
  }
  process.exitCode = args.includes("--fake-fail") ? 7 : 0;
}, 10);
