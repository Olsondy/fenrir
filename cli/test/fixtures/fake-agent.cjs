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
// The prompt arrives on stdin. --fake-ignore-stdin exits without reading it,
// as an agent that fails at startup would.
if (args.includes("--fake-ignore-stdin")) process.exit(0);
let stdin = "";
try {
  stdin = fs.readFileSync(0, "utf8");
} catch {
  stdin = "";
}
const receipt = {
  args,
  kind,
  cwd: process.cwd(),
  stdin,
  home:
    process.env[kind === "codex" ? "CODEX_HOME" : "CLAUDE_CONFIG_DIR"] ?? null,
};
const card = /\[chain-card:(\d)(?::(\w+))?\]/.exec(stdin);
const chainLog = option("--fake-chain-log");
if (card && chainLog) fs.appendFileSync(chainLog, `${card[1]}\n`);
const homeLog = option("--fake-home-log");
if (homeLog)
  fs.appendFileSync(
    homeLog,
    `${JSON.stringify({ card: card?.[1], home: receipt.home })}\n`,
  );
const resumed =
  args.includes("resume") ||
  args.includes("--resume") ||
  args.includes("--conversation");
fs.writeFileSync(
  path.join(process.cwd(), "receipt.json"),
  JSON.stringify(receipt),
);
process.stderr.write("fake stderr\n");
const emit = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
if (!args.includes("--fake-no-session")) {
  if (kind === "codex") emit({ type: "thread.started", thread_id: session });
  if (kind === "claude") {
    emit({
      type: "system",
      subtype: "init",
      session_id: session,
      model: "fake-model",
    });
  }
  if (kind === "agy") emit({ event: "init", conversation_id: session });
}
// One action of each kind, so dispatch tests see agent activity.
if (kind === "codex") {
  const item = {
    id: "item_1",
    type: "command_execution",
    command: "git status",
  };
  emit({ type: "item.started", item: { ...item, status: "in_progress" } });
  emit({
    type: "item.completed",
    item: { ...item, exit_code: 0, status: "completed" },
  });
}
if (kind === "agy") {
  for (const state of ["ACTIVE", "DONE"]) {
    emit({
      event: "step_update",
      step_update: {
        step_index: 1,
        state,
        step_type: "tool",
        tool_name: "run_command",
        tool_info: { parameters: { CommandLine: "git status" } },
        // Usage for this attempt's model step, as agy reports it.
        ...(state === "DONE"
          ? {
              usage: {
                input_tokens: 50,
                output_tokens: 5,
                thinking_tokens: 2,
                cache_read_tokens: 20,
              },
            }
          : {}),
      },
    });
  }
}
if (kind === "claude") {
  emit({
    type: "assistant",
    message: {
      id: "message_1",
      model: "fake-model",
      usage: { input_tokens: 5, cache_read_input_tokens: 15, output_tokens: 4 },
      content: [
        {
          type: "tool_use",
          id: "tool_1",
          name: "Bash",
          input: { command: "git status" },
        },
      ],
    },
  });
}
const cardGates = option("--fake-card-gates");
const gate =
  card && cardGates ? `${cardGates}-${card[1]}` : option("--fake-gate");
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
  const message = card
    ? card[2] === "missing"
      ? "No status line."
      : card[2] === "blocked"
        ? "STATUS: blocked\nBlocked."
        : "\nSTATUS: done\nFinished."
    : resumed
      ? "resumed"
      : "completed";
  if (kind === "codex") {
    fs.writeFileSync(args[args.indexOf("-o") + 1], message);
    emit({
      type: "item.completed",
      item: { type: "agent_message", text: message },
    });
    // Codex reports session totals: a resumed turn includes the first one.
    emit({
      type: "turn.completed",
      usage: resumed
        ? { input_tokens: 250, cached_input_tokens: 100, output_tokens: 30 }
        : { input_tokens: 100, cached_input_tokens: 40, output_tokens: 10 },
    });
  } else if (kind === "claude") {
    emit({
      type: "result",
      subtype: "success",
      is_error: false,
      result: message,
      usage: { input_tokens: 5, cache_read_input_tokens: 15, output_tokens: 4 },
      total_cost_usd: resumed ? 0.3 : 0.1,
    });
  } else {
    emit({
      event: "result",
      result: {
        status: "SUCCESS",
        response: message,
        conversation_id: args.includes("--fake-no-session") ? "" : session,
        // The conversation's total; fenrir uses the attempt's steps instead.
        usage: { input_tokens: 999, output_tokens: 99 },
      },
    });
  }
  process.exitCode =
    args.includes("--fake-fail") || card?.[2] === "failed" ? 7 : 0;
}, 10);
