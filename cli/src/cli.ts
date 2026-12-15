#!/usr/bin/env node
import { Command, CommanderError } from "commander";
import { board, exportBoard } from "./commands/board.js";
import { dispatch } from "./commands/dispatch.js";
import { doctor, formatDoctor } from "./commands/doctor.js";
import { setup } from "./commands/setup.js";
import { status } from "./commands/status.js";
import { mark, taskAdd, taskSet } from "./commands/task.js";
import { watch } from "./commands/watch.js";

const program = new Command()
  .name("fenrir")
  .description("A vendor-neutral workflow for coding agents")
  .showHelpAfterError()
  .exitOverride();

program
  .command("setup")
  .description("Install bundled skills and create project configuration")
  .option("-y, --yes", "Apply writes without prompting")
  .option("--dry-run", "Preview changes without writing")
  .option("--skills-only", "Only install skills")
  .option("--config-only", "Only create project configuration")
  .action(async (options) => {
    const result = await setup(options);
    process.exitCode = result.exitCode;
  });

program
  .command("dispatch")
  .description("Start or resume an agent in a ticket worktree")
  .requiredOption("--role <role>", "Configured role")
  .requiredOption("--branch <branch>", "Worktree branch")
  .requiredOption("--prompt-file <file>", "Task prompt file")
  .option("--run <id>", "Run id (defaults to the current run)")
  .option("--resume <agent>", "Resume a finished agent in this run")
  .option("--task <id>", "Task this attempt works on (see fenrir task add)")
  .option(
    "--attach-diff <base>",
    "Append the worktree status, commits and diff since <base> to the prompt",
  )
  .action(async (options) => console.log(await dispatch(options)));

program
  .command("status")
  .description("Show the current run state")
  .option("--run <id>", "Run id (defaults to the current run)")
  .option("--json", "Print structured status; elapsed is in seconds")
  .action(async (options) => console.log(await status(options)));

program
  .command("watch")
  .description("Wait for an agent to exit and print one event")
  .option("--run <id>", "Run id (defaults to the current run)")
  .option("--timeout <s>", "Maximum wait in seconds (non-negative)")
  .action(async (options) => {
    const result = await watch(options);
    if (result.warning) console.error(result.warning);
    if (result.code === 0 || result.code === 2) console.log(result.message);
    else console.error(result.message);
    process.exitCode = result.code;
  });

const collect = (value: string, previous: string[]) => [...previous, value];
const task = program
  .command("task")
  .description("Record the run's tasks in its event log");

task
  .command("add <task>")
  .description("Register a task")
  .requiredOption("--title <text>", "What the task delivers")
  .requiredOption("--owner <who>", "host, user or a configured role")
  .option(
    "--after <task>",
    "Task this one depends on (repeatable)",
    collect,
    [],
  )
  .option("--run <id>", "Run id (defaults to the current run)")
  .action(async (id: string, options) =>
    console.log(await taskAdd(id, options)),
  );

task
  .command("set <task> <status>")
  .description(
    "Set a task's status: planned, ready, running, checking, rework, waiting-user, done, failed or dropped",
  )
  .option(
    "--note <text>",
    "Reason or context (required for failed and dropped)",
  )
  .option("--ref <path>", "File with the evidence, inside the project")
  .option(
    "--verdict <verdict>",
    "Review outcome for done: passed or needs_changes",
  )
  .option("--by <task>", "Registered task sending this task back (rework only)")
  .option("--run <id>", "Run id (defaults to the current run)")
  .action(async (id: string, value: string, options) =>
    console.log(await taskSet(id, value, options)),
  );

program
  .command("mark <phase>")
  .description(
    "Record the workflow phase: plan, signoff, build, review, ci or merge",
  )
  .option("--note <text>", "Context for the phase change")
  .option(
    "--issue <n>",
    "GitHub issue this run works on (repeat for several)",
    collect,
    [],
  )
  .option("--title <text>", "The requirement's title for the tracking board")
  .option("--run <id>", "Run id (defaults to the current run)")
  .action(async (phase: string, options) =>
    console.log(await mark(phase, options)),
  );

program
  .command("board")
  .description(
    "Serve a local board of runs and tickets, or write it to a static file; can set a role's model",
  )
  .option("--run <id>", "Run to open first")
  .option("--spec <n>", "GitHub issue number of a spec to open first")
  .option(
    "--port <n>",
    "Port on 127.0.0.1 (default 4317, or a free port if taken)",
  )
  .option(
    "--out <file>",
    "Write the board with its data to one static HTML file instead of serving it",
  )
  .action(async (options) => {
    if (options.out !== undefined) {
      const { path } = await exportBoard(options);
      console.log(path);
      return;
    }
    const { server, url } = await board(options);
    console.log(url);
    const stop = () => {
      void server.close().then(() => process.exit(0));
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  });

program
  .command("doctor")
  .description("Check configuration, agent CLIs and prerequisites")
  .option("--json", "Print structured diagnostic checks")
  .action(async (options: { json?: boolean }) => {
    const report = await doctor();
    console.log(formatDoctor(report, options.json));
    process.exitCode = report.ok ? 0 : 1;
  });

try {
  await program.parseAsync();
} catch (error) {
  if (error instanceof CommanderError) {
    process.exitCode = error.exitCode === 0 ? 0 : 1;
  } else {
    console.error(error instanceof Error ? error.message : "Unknown CLI error");
    process.exitCode = 1;
  }
}
