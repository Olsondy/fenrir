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
const session = resumed
  ? args[args.indexOf("--resume") + 1]
  : `host-session-${JSON.parse(fs.readFileSync(path.join(directory, "host.json"), "utf8")).turns}`;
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
  session_id: session,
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
} else if (
  script.startsWith("queue") &&
  prompt.includes("<fenrir-skill>") &&
  !prompt.includes("Agent agent-")
) {
  for (const task of ["card1", "card2", "card3"]) add(task, "worker");
  const mode = script.slice("queue-".length).split("-")[0];
  for (let number = 1; number <= 3; number++) {
    const suffix =
      number === 2 && ["failed", "blocked", "missing"].includes(mode)
        ? `:${mode}`
        : "";
    fs.writeFileSync(
      path.join(directory, `card${number}.md`),
      `[chain-card:${number}${suffix}]`,
    );
  }
  for (let number = 1; number <= 3; number++) {
    fenrir(
      "dispatch",
      "--run",
      run,
      "--role",
      "worker",
      "--branch",
      "feat/chain",
      "--prompt-file",
      path.join(directory, `card${number}.md`),
      "--task",
      `card${number}`,
      ...(number === 1 ? [] : ["--after", `card${number - 1}`]),
    );
  }
  if (mode === "deleted") fs.unlinkSync(path.join(directory, "card2.md"));
  if (mode === "answer") {
    add("during", "user");
    ask("during", "Continue after the chain?");
  }
  if (mode === "fresh") {
    fs.writeFileSync(path.join(directory, "plan.md"), "The approved plan.\n");
    event({ type: "phase.marked", phase: "signoff" });
    add("signoff", "user");
    ask("signoff", "Plan?");
  }
} else if (
  script.startsWith("queue") &&
  script.includes("corrections") &&
  prompt.includes("Agent agent-") &&
  !fs.existsSync(path.join(directory, "corrections-started"))
) {
  if (
    script.endsWith("-resume") &&
    !fs.existsSync(path.join(directory, "failed-once"))
  ) {
    fs.writeFileSync(path.join(directory, "failed-once"), "");
    process.exit(1);
  }
  const agents = JSON.parse(
    fs.readFileSync(path.join(directory, "run.json"), "utf8"),
  ).agents;
  const host = JSON.parse(
    fs.readFileSync(path.join(directory, "host.json"), "utf8"),
  );
  fs.writeFileSync(
    path.join(directory, "corrections-started"),
    JSON.stringify({
      turn: host.turns,
      news: host.turn_news,
      delivered: host.delivered,
      queue_break: host.queue_break,
    }),
  );
  for (let number = 1; number <= 3; number++) {
    const task = `card${number}`;
    const agent = agents.find((entry) => entry.task === task);
    fs.writeFileSync(
      path.join(directory, `${task}.md`),
      `[chain-card:${number}]`,
    );
    set(task, "ready");
    fenrir(
      "dispatch",
      "--run",
      run,
      "--role",
      "worker",
      "--branch",
      "feat/chain",
      "--prompt-file",
      path.join(directory, `${task}.md`),
      "--task",
      task,
      ...(agent ? ["--resume", agent.name] : []),
      ...(number === 1 ? [] : ["--after", `card${number - 1}`]),
    );
  }
  if (script.endsWith("-fail")) process.exit(1);
  if (script.endsWith("-interrupt")) {
    fs.writeFileSync(path.join(directory, "interrupt-ready"), "");
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
  }
} else if (
  script.includes("corrections") &&
  prompt.includes("Agent agent-") &&
  JSON.parse(fs.readFileSync(path.join(directory, "host.json"), "utf8")).queue
    .length > 0
) {
  const host = JSON.parse(
    fs.readFileSync(path.join(directory, "host.json"), "utf8"),
  );
  fs.writeFileSync(
    path.join(directory, "corrections-retried"),
    JSON.stringify({
      queue: host.queue.map((entry) => entry.id),
      news: host.turn_news,
      delivered: host.delivered,
    }),
  );
} else if (script.startsWith("queue") && prompt.includes("Agent agent-")) {
  if (
    script.endsWith("-retry") &&
    !fs.existsSync(path.join(directory, "failed-once"))
  ) {
    fs.writeFileSync(path.join(directory, "failed-once"), "");
    process.exit(1);
  }
  for (const task of ["card1", "card2", "card3"]) set(task, "done");
  add("merge", "user");
  ask(
    "merge",
    fs.existsSync(path.join(directory, "corrections-started"))
      ? "Inspect corrected chain results?"
      : "Inspect chain results?",
  );
} else if (
  script.startsWith("fresh") &&
  prompt.includes("continues the run after")
) {
  if (
    script === "fresh-fail" &&
    !fs.existsSync(path.join(directory, "failed-once"))
  ) {
    fs.writeFileSync(path.join(directory, "failed-once"), "");
    process.exit(1);
  }
  if (
    script === "fresh-change" &&
    !fs.existsSync(path.join(directory, "revised"))
  ) {
    fs.writeFileSync(path.join(directory, "revised"), "");
    event({ type: "phase.marked", phase: "signoff" });
    ask("signoff", "Revised plan?");
  } else {
    fenrir("mark", "build", "--run", run);
    set("signoff", "done");
    add("merge", "user");
    ask("merge", "Continue?");
  }
} else if (script.startsWith("lite-")) {
  const code = script === "lite-code";
  const dispatch = (task, card) => {
    const file = path.join(directory, `${task}.md`);
    fs.writeFileSync(file, `[chain-card:${card}] ${task}\n`);
    fenrir(
      "dispatch",
      "--run",
      run,
      "--role",
      "builder",
      "--branch",
      branch,
      "--prompt-file",
      file,
      "--task",
      task,
    );
  };
  if (prompt.includes("<fenrir-skill>")) {
    fenrir("mark", "build", "--run", run);
    add("card", "builder");
    dispatch("card", 1);
  } else if (prompt.includes('"task":"card"')) {
    set("card", "done");
    const worktree = path.join(root, ".worktree", branch);
    const file = code ? "change.js" : "change.md";
    fs.writeFileSync(
      path.join(worktree, file),
      code ? "console.log(1);\n" : "# Change\n",
    );
    git("-C", worktree, "add", "-f", file);
    git("-C", worktree, "commit", "-m", "feat: change");
    const head = git("-C", worktree, "rev-parse", "HEAD").toString().trim();
    fs.writeFileSync(path.join(root, "pr-head"), head);
    add("ci", "host");
    if (code) {
      add("review", "builder");
      fenrir("mark", "review", "--run", run);
      dispatch("review", 2);
    }
    fenrir("mark", "ci", "--run", run);
  } else if (prompt.includes('"task":"review"')) {
    fenrir(
      "task",
      "set",
      "--run",
      run,
      "review",
      "done",
      "--verdict",
      "passed",
    );
  } else if (
    prompt.includes("pull request #7") &&
    prompt.includes("- tests: passed")
  ) {
    set("ci", "done");
    fenrir("mark", "merge", "--run", run);
    add("merge", "user");
    ask("merge", "Merge the lite PR?");
  } else if (prompt.includes("answered task merge")) {
    set("merge", "done");
    fs.writeFileSync(path.join(directory, "summary.md"), "Changed one file.\n");
  }
} else if (prompt.includes("<fenrir-skill>")) {
  if (script.startsWith("fresh")) {
    fs.writeFileSync(path.join(directory, "plan.md"), "The approved plan.\n");
    event({ type: "phase.marked", phase: "signoff" });
    add("signoff", "user");
    ask("signoff", "Plan?");
  }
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
  session_id: session,
  result: "end of turn",
  permission_denials: denied,
  usage: { input_tokens: 10, output_tokens: 2 },
  total_cost_usd: 0.1,
});
