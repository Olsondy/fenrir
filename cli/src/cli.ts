#!/usr/bin/env node
import { Command, CommanderError } from "commander";
import { dispatch } from "./commands/dispatch.js";
import { doctor, formatDoctor } from "./commands/doctor.js";
import { status } from "./commands/status.js";
import { watch } from "./commands/watch.js";

const program = new Command()
  .name("fenrir")
  .description("A vendor-neutral workflow for coding agents")
  .showHelpAfterError()
  .exitOverride();

program
  .command("dispatch")
  .description("Start or resume an agent in a ticket worktree")
  .requiredOption("--role <role>", "Configured role")
  .requiredOption("--branch <branch>", "Worktree branch")
  .requiredOption("--prompt-file <file>", "Task prompt file")
  .option("--run <id>", "Run id (defaults to the current run)")
  .option("--resume <agent>", "Resume a finished agent in this run")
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
    if (result.code === 0 || result.code === 2) console.log(result.message);
    else console.error(result.message);
    process.exitCode = result.code;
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
