#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { Command, CommanderError, Option } from "commander";
import { entryCommand } from "./commands/batch.js";
import { board, exportBoard } from "./commands/board.js";
import { dispatch } from "./commands/dispatch.js";
import { doctor, formatDoctor } from "./commands/doctor.js";
import {
  hostAnswer,
  hostCheck,
  hostResume,
  hostStart,
  hostStop,
  hostWait,
} from "./commands/host.js";
import { setup } from "./commands/setup.js";
import { status } from "./commands/status.js";
import { mark, taskAdd, taskBatch, taskSet } from "./commands/task.js";
import { ticketCreate } from "./commands/ticket.js";
import { watch } from "./commands/watch.js";
import { agentKindSchema } from "./config/schema.js";

const agentOption = (flags: string, description: string) =>
  new Option(flags, description).choices(agentKindSchema.options);

const { version } = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
) as { version: string };

const program = new Command()
  .name("fenrir")
  .description("A vendor-neutral workflow for coding agents")
  .version(version)
  .showHelpAfterError()
  .addHelpText(
    "after",
    `
First use: run "fenrir setup" in your project. fenrir does not work before that.
It installs the skill for your agents and creates the project configuration.

If you are an agent that installs fenrir for a user, run "fenrir setup" now,
without --yes: it changes nothing in the project, and prints the questions to
ask the user. Then run it with --yes and the options for the answers.`,
  )
  .exitOverride();

program
  .command("setup")
  .description("Install bundled skills and create project configuration")
  .option("-y, --yes", "Apply writes without prompting")
  .option("--dry-run", "Preview changes without writing")
  .option("--skills-only", "Only install skills")
  .option("--config-only", "Only create project configuration")
  .option("--host", "Add a managed host section to the configuration")
  .option(
    "--separate-sessions",
    "Give the worker its own directory, so that its sessions stay out of yours",
  )
  .addOption(agentOption("--worker <agent>", "Agent that writes the code"))
  .addOption(agentOption("--reviewer <agent>", "Agent that reviews it"))
  .addOption(
    agentOption(
      "--planner <agent>",
      "Plan partner; default: the reviewer's agent",
    ),
  )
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
  .requiredOption("--run <id>", "Run id")
  .option(
    "--resume <agent>",
    "Continue a finished agent; start a new session with context if its directory or provider changed",
  )
  .option(
    "--new-session",
    "Start a new session with earlier messages (requires --resume)",
  )
  .option(
    "--after <task>",
    "Queue after the last task of this managed run's chain",
  )
  .option("--task <id>", "Task this attempt works on (see fenrir task add)")
  .option("--from <ref>", "Where a new branch starts")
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
  .requiredOption("--run <id>", "Run id")
  .option("--timeout <s>", "Maximum wait in seconds (non-negative)")
  .action(async (options) => {
    const result = await watch(options);
    if (result.warning) console.error(result.warning);
    if (result.code === 0 || result.code === 2) console.log(result.message);
    else console.error(result.message);
    process.exitCode = result.code;
  });

const host = program
  .command("host")
  .description("Start, follow and close the managed host of a run");

host
  .command("check")
  .description("Check the run's branch before merging")
  .requiredOption("--run <id>", "Run id")
  .action(async (options) => {
    const result = await hostCheck(options);
    console.log(result.message);
    process.exitCode = result.code;
  });

host
  .command("start")
  .description("Start the host of a new run in a session of its own")
  .requiredOption("--run <id>", "New run id")
  .requiredOption("--branch <branch>", "Feature branch of the run")
  .requiredOption("--prompt-file <file>", "The requirement")
  .option("--after-run <id>", "Finished run whose summary the host reads")
  .option("--level <lite|full>", "Run level")
  .action(async (options) => console.log(await hostStart(options)));

host
  .command("wait")
  .description(
    "Wait until the host needs the user, is blocked or is closed, and print one event",
  )
  .requiredOption("--run <id>", "Run id")
  .option("--timeout <s>", "Maximum wait in seconds (non-negative)")
  .action(async (options) => {
    const result = await hostWait(options);
    if (result.code === 3) console.error(result.message);
    else console.log(result.message);
    process.exitCode = result.code;
  });

host
  .command("answer")
  .description("Pass the user's answer to a waiting task")
  .requiredOption("--run <id>", "Run id")
  .requiredOption("--task <id>", "Task that waits for the user")
  .requiredOption("--file <file>", "The user's words")
  .action(async (options) => console.log(await hostAnswer(options)));

host
  .command("resume")
  .description("Continue a blocked or interrupted host in its session")
  .requiredOption("--run <id>", "Run id")
  .action(async (options) => console.log(await hostResume(options)));

host
  .command("stop")
  .description("Close the host without the closing checks")
  .requiredOption("--run <id>", "Run id")
  .requiredOption("--reason <text>", "Why the run is abandoned")
  .action(async (options) => console.log(await hostStop(options)));

program
  .command("ticket")
  .description("Create GitHub sub-tickets for the run's tasks")
  .command("create")
  .description("Create or recover a task issue and link it under its parent")
  .requiredOption("--run <id>", "Run id")
  .requiredOption("--task <task>", "Task with a branch")
  .requiredOption("--title <text>", "Issue title")
  .requiredOption("--body-file <file>", "Issue body as a UTF-8 file")
  .option(
    "--parent <n>",
    "Parent issue number (defaults to the run's only issue)",
  )
  .action(async (options) => console.log(await ticketCreate(options)));

const task = program
  .command("task")
  .description("Record the run's tasks in its event log");

task.addCommand(
  entryCommand("add")
    .copyInheritedSettings(task)
    .requiredOption("--run <id>", "Run id")
    .action(async (id: string, options) =>
      console.log(await taskAdd(id, options)),
    ),
);

task.addCommand(
  entryCommand("set")
    .copyInheritedSettings(task)
    .requiredOption("--run <id>", "Run id")
    .action(async (id: string, value: string, options) =>
      console.log(await taskSet(id, value, options)),
    ),
);

task
  .command("batch")
  .description(
    "Record tasks, statuses and phases together from stdin or a UTF-8 file",
  )
  .requiredOption("--run <id>", "Run id")
  .option(
    "--file <file>",
    "Read a UTF-8 file instead of stdin (relative to the caller's directory)",
  )
  .action(async (options) => console.log(await taskBatch(options)));

program.addCommand(
  entryCommand("mark")
    .copyInheritedSettings(program)
    .requiredOption("--run <id>", "Run id")
    .action(async (phase: string, options) =>
      console.log(await mark(phase, options)),
    ),
);

program
  .command("board")
  .option("--stop", "Stop this project's board")
  .description(
    "Serve a local board of runs and tickets, or write it to a static file; can set the model and effort of roles and the managed host",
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
    if (options.stop) {
      const result = await board(options);
      if ("message" in result) console.log(result.message);
      return;
    }
    if (options.out !== undefined) {
      const { path } = await exportBoard(options);
      console.log(path);
      return;
    }
    const result = await board(options);
    if ("message" in result) {
      console.log(result.message);
      return;
    }
    const { server, url } = result;
    console.log(url);
    if (!server) return;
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
