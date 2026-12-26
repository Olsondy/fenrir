import { Command, CommanderError } from "commander";
import type { MarkOptions, TaskAddOptions, TaskSetOptions } from "./task.js";

export type BatchEntry = { line: number } & (
  | { kind: "add"; task: string; options: TaskAddOptions }
  | { kind: "set"; task: string; status: string; options: TaskSetOptions }
  | { kind: "mark"; phase: string; options: MarkOptions }
  | { kind: "invalid"; failedAdd?: string }
);

export type EntryKind = "add" | "set" | "mark";

/** Both CLI forms use these argument and option definitions. */
export function entryCommand(kind: EntryKind): Command {
  const collect = (value: string, previous: string[]) => [...previous, value];
  const command = new Command(kind);
  switch (kind) {
    case "add":
      return command
        .argument("<task>")
        .description("Register a task")
        .requiredOption("--title <text>", "What the task delivers")
        .requiredOption("--owner <who>", "host, user or a configured role")
        .option(
          "--branch <branch>",
          "Branch of its own: makes this task a sub-ticket",
        )
        .option(
          "--after <task>",
          "Task this one depends on (repeatable)",
          collect,
          [],
        );
    case "set":
      return command
        .argument("<task>")
        .argument("<status>")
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
        .option(
          "--by <task>",
          "Registered task sending this task back (rework only)",
        );
    case "mark":
      return command
        .argument("<phase>")
        .description(
          "Record the workflow phase: plan, signoff, build, review, ci or merge",
        )
        .option("--note <text>", "Context for the phase change")
        .option("--level <lite|full>", "Run level")
        .option(
          "--issue <n>",
          "GitHub issue this run works on (repeat for several)",
          collect,
          [],
        )
        .option(
          "--title <text>",
          "The requirement's title for the tracking board",
        );
  }
}

/** Tokenize shell-like words without interpreting paths, variables or comments. */
export function parseBatch(text: string): {
  entries: BatchEntry[];
  problems: { line: number; message: string }[];
} {
  const entries: BatchEntry[] = [];
  const problems: { line: number; message: string }[] = [];
  const input = text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  let line = 1;
  let start = 1;
  let quote: "'" | '"' | undefined;
  let quoteLine = 1;
  let word = "";
  let active = false;
  let words: string[] = [];
  const finishWord = () => {
    if (active) words.push(word);
    active = false;
    word = "";
  };
  const finishEntry = () => {
    finishWord();
    if (words.length === 0) return;
    const [kind, ...args] = words;
    let command: Command | undefined;
    try {
      if (kind !== "add" && kind !== "set" && kind !== "mark") {
        throw new Error(`Unknown entry "${kind}". Use add, set or mark.`);
      }
      command = entryCommand(kind)
        .helpOption(false)
        .showSuggestionAfterError(false)
        .allowExcessArguments(false)
        .exitOverride()
        .configureOutput({ writeOut: () => {}, writeErr: () => {} });
      command.parse(args, { from: "user" });
      const options = command.opts();
      const first = command.args[0];
      if (first === undefined) throw new Error("Missing entry argument.");
      if (kind === "add")
        entries.push({
          line: start,
          kind,
          task: first,
          options: options as TaskAddOptions,
        });
      else if (kind === "set") {
        const status = command.args[1];
        if (status === undefined) throw new Error("Missing status argument.");
        entries.push({
          line: start,
          kind,
          task: first,
          status,
          options,
        });
      } else entries.push({ line: start, kind, phase: first, options });
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      problems.push({
        line: start,
        message:
          error instanceof CommanderError
            ? error.message.replace(/^error: /, "")
            : error.message,
      });
      const failedAdd =
        kind === "add"
          ? (command?.args[0] ??
            (args[0]?.startsWith("-") ? undefined : args[0]))
          : undefined;
      entries.push({
        line: start,
        kind: "invalid",
        ...(failedAdd === undefined ? {} : { failedAdd }),
      });
    }
    words = [];
  };
  for (let i = 0; i < input.length; i++) {
    const char = input[i];
    if (quote) {
      if (char === quote) quote = undefined;
      else if (
        quote === '"' &&
        char === "\\" &&
        (input[i + 1] === '"' || input[i + 1] === "\\")
      )
        word += input[++i];
      else word += char;
    } else if (char === '"' || char === "'") {
      if (!active && words.length === 0) start = line;
      active = true;
      quote = char;
      quoteLine = line;
    } else if (char === " " || char === "\t") finishWord();
    else if (char === "\n") finishEntry();
    else {
      if (!active && words.length === 0) start = line;
      active = true;
      word += char;
    }
    if (char === "\n") line++;
  }
  if (quote) {
    problems.push({
      line: start,
      message: `Unterminated quote starting on line ${quoteLine}.`,
    });
    entries.push({
      line: start,
      kind: "invalid",
      ...(words[0] === "add" && words[1] ? { failedAdd: words[1] } : {}),
    });
  } else finishEntry();
  return { entries, problems };
}
