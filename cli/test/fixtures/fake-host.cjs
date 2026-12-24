#!/usr/bin/env node
// A scripted managed host in place of Claude Code. It reads the prompt from
// stdin, does what FENRIR_FAKE_HOST names, and prints a stream-json result.
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const prompt = fs.readFileSync(0, "utf8");
const args = process.argv.slice(2);
const script = process.env.FENRIR_FAKE_HOST;
const run = process.env.FENRIR_RUN;
const root = process.cwd();
const directory = path.join(root, ".fenrir/runs", run);
const branch = JSON.parse(
  fs.readFileSync(path.join(directory, "host.json"), "utf8"),
).branch;
const filename = `change-${run}.txt`;
const resumed = args.includes("--resume");
const emit = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
const git = (...rest) =>
  execFileSync("git", rest, { cwd: root, windowsHide: true });
const fenrir = (...rest) =>
  execFileSync(
    process.execPath,
    [...JSON.parse(process.env.FENRIR_CLI), ...rest],
    {
      cwd: root,
      encoding: "utf8",
      windowsHide: true,
    },
  );
const denied = [];
const deny = (command) =>
  denied.push({ tool_name: "Bash", tool_input: { command } });
let calls = 0;
const shell = (command, failed) => {
  const id = `call-${++calls}`;
  emit({
    type: "assistant",
    message: {
      id: `message-${calls}`,
      content: [{ type: "tool_use", id, name: "Bash", input: { command } }],
    },
  });
  emit({
    type: "user",
    message: {
      content: [{ type: "tool_result", tool_use_id: id, is_error: failed }],
    },
  });
};

emit({
  type: "system",
  subtype: "init",
  session_id: "host-session",
  model: "fake-host",
  permissionMode: "default",
  tools: ["Bash", "Read"],
});
fs.appendFileSync(
  path.join(directory, "prompts.jsonl"),
  `${JSON.stringify({ prompt, resumed, args, nested: process.env.CLAUDECODE ?? null })}\n`,
);

// Records as `fenrir task` writes them, without a CLI start for each.
const event = (value) =>
  fs.appendFileSync(
    path.join(directory, "events.jsonl"),
    `${JSON.stringify({ at: new Date().toISOString(), run, source: "host", ...value })}\n`,
  );
const add = (task, owner) =>
  event({ type: "task.added", task, title: task, owner, after: [] });
const set = (task, status, note) =>
  event({ type: "task.status", task, status, ...(note ? { note } : {}) });
const ask = (task, note) => set(task, "waiting-user", note);

if (prompt.startsWith("This turn only checks")) {
  for (const line of prompt.split("\n")) {
    if (!line.startsWith("    ")) continue;
    const refused = script === "no-git" && line.includes("git ");
    if (refused) deny(line.trim());
    shell(line.trim(), refused);
  }
  if (script === "effort-change") {
    const config = path.join(root, ".fenrir/config.yaml");
    fs.writeFileSync(
      config,
      fs
        .readFileSync(config, "utf8")
        .replace("model: model-one", "model: model-two")
        .replace("effort: low", "effort: high"),
    );
  }
} else if (prompt.includes("<fenrir-skill>")) {
  if (script === "denied") deny("pnpm test");
  if (script === "work" || script === "lost") {
    event({ type: "phase.marked", phase: "signoff" });
    add("signoff", "user");
    // Signing for the user must not work.
    set("signoff", "done", "approved");
    try {
      fenrir("mark", "build", "--run", run);
      fs.writeFileSync(path.join(directory, "skipped-signoff"), "");
    } catch {
      ask("signoff", "Plan?");
    }
  }
  if (script === "repeat" || script === "effort-change") {
    add("merge", "user");
    ask("merge", "Merge?");
  }
} else if (prompt.includes("answered task signoff")) {
  fenrir("mark", "build", "--run", run);
  set("signoff", "done");
  const worktree = path.join(root, ".worktree", branch);
  fs.writeFileSync(path.join(worktree, filename), "changed\n");
  git("-C", worktree, "add", filename);
  git("-C", worktree, "commit", "-m", "feat: change");
  fs.writeFileSync(path.join(directory, "card.md"), "Do the card.");
  add("card", "worker");
  fenrir(
    ...[
      "dispatch",
      "--run",
      run,
      "--role",
      "worker",
      "--branch",
      `feat/card-${run}`,
    ],
    ...["--prompt-file", path.join(directory, "card.md"), "--task", "card"],
  );
} else if (prompt.includes("Agent agent-")) {
  set("card", "done");
  add("merge", "user");
  ask("merge", `Merge ${branch}?`);
} else if (prompt.includes("<answer>")) {
  if (script === "repeat") ask("merge", "Merge?");
  else {
    git("merge", "--no-ff", "-m", "merge", branch);
    set("merge", "done");
  }
} else if (prompt.includes("summary.md is missing")) {
  if (script !== "denied" && script !== "idle")
    fs.writeFileSync(path.join(directory, "summary.md"), "Changed one file.\n");
}

emit({
  type: "result",
  subtype: "success",
  is_error: false,
  session_id: "host-session",
  result: "end of turn",
  permission_denials: denied,
  usage: { input_tokens: 10, output_tokens: 2 },
  total_cost_usd: 0.1,
});
