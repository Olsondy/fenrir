#!/usr/bin/env node
import { Command, CommanderError } from "commander";

const program = new Command()
  .name("fenrir")
  .description("A vendor-neutral workflow for coding agents")
  .showHelpAfterError()
  .exitOverride();

for (const [name, description] of [
  ["dispatch", "Start or resume an agent in a ticket worktree"],
  ["watch", "Wait for an agent to exit and print one event"],
  ["status", "Show the current run state"],
  ["doctor", "Check configuration, agent CLIs and prerequisites"],
] as const) {
  program
    .command(name)
    .description(description)
    .action(() => {
      console.error(`${name}: not implemented`);
      process.exitCode = 1;
    });
}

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
