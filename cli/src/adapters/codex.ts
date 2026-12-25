import {
  effortArgs,
  emptyResponseMessage,
  errorText,
  events,
  firstNonEmptyLine,
  modelArgs,
  nonEmpty,
  parseJsonRecord,
  readVersion,
  record,
  requireSessionId,
  singleLine,
  subtractUsage,
  text,
  tokenCounts,
  usageReporter,
} from "./shared.js";
import type {
  Activity,
  Adapter,
  AdapterOptions,
  StreamParserOptions,
} from "./types.js";

function eventError(event: { error?: unknown; message?: unknown }): string {
  return (
    nonEmpty(errorText(event.error)) || nonEmpty(errorText(event.message)) || ""
  );
}

export function createCodexAdapter(command = "codex"): Adapter {
  function build(
    prompt: string,
    opts: AdapterOptions = {},
    sessionId?: string,
  ) {
    if (!opts.outputFile?.trim()) {
      throw new Error(
        "Codex requires opts.outputFile for its final message. Create the parent directory before spawning the command.",
      );
    }
    return [
      command,
      ...(opts.launchArgs ?? []),
      "-c",
      "check_for_update_on_startup=false",
      "exec",
      ...(sessionId ? ["resume", sessionId] : []),
      ...modelArgs("-m", opts.model),
      ...effortArgs(opts.effort),
      "--json",
      "-o",
      opts.outputFile,
      "--",
      prompt,
    ];
  }

  const adapter: Adapter = {
    kind: "codex",
    command,
    testedVersionRange: "=0.171.0 || =0.173.0",
    buildCommand: build,
    buildResume(sessionId, prompt, opts) {
      requireSessionId(sessionId);
      return build(prompt, opts, sessionId);
    },
    buildInvocation(prompt, opts) {
      return { argv: build("-", opts), stdin: prompt };
    },
    buildResumeInvocation(sessionId, prompt, opts) {
      requireSessionId(sessionId);
      return { argv: build("-", opts, sessionId), stdin: prompt };
    },
    parseSessionId(stream) {
      for (const event of events(stream)) {
        if (event.type === "thread.started") {
          const id = nonEmpty(event.thread_id);
          if (id) return id;
        }
      }
      return null;
    },
    parseResult(exitCode, output) {
      let completed = false;
      let failed = false;
      let finalMessage = "";
      let failureMessage = "";
      let lastError = "";
      for (const event of events(output)) {
        if (event.type === "turn.started") {
          completed = false;
          failed = false;
          finalMessage = "";
          failureMessage = "";
          lastError = "";
        } else if (event.type === "item.completed") {
          const item = record(event.item);
          if (item?.type === "agent_message") {
            finalMessage = text(item.text) ?? "";
          }
        } else if (event.type === "turn.completed") {
          completed = true;
        } else if (event.type === "turn.failed") {
          failed = true;
          failureMessage = eventError(event) || failureMessage;
        } else if (event.type === "error") {
          completed = false;
          lastError = eventError(event) || lastError;
        }
      }
      const message = nonEmpty(finalMessage);
      const reason = failed
        ? failureMessage || lastError
        : !completed
          ? lastError
          : "";
      return {
        ok: exitCode === 0 && completed && !failed && !!message,
        finalMessage:
          reason ||
          message ||
          (exitCode !== 0 ? output.trim() : emptyResponseMessage("codex")),
      };
    },
    createStreamParser(options: StreamParserOptions = {}) {
      const activityParser = adapter.createActivityParser();
      const report = usageReporter();
      return {
        parse(line) {
          const activities = activityParser.parse(line);
          const event = parseJsonRecord(line);
          const raw =
            event?.type === "turn.completed" ? record(event.usage) : undefined;
          if (!raw) return { activities };
          // Codex reports session totals: a resumed turn includes earlier attempts.
          const usage = report(
            subtractUsage(
              tokenCounts({
                input_tokens: raw.input_tokens,
                cached_input_tokens: raw.cached_input_tokens,
                output_tokens: raw.output_tokens,
                reasoning_tokens: raw.reasoning_output_tokens,
              }),
              options.baseline,
            ),
          );
          return usage ? { activities, usage } : { activities };
        },
      };
    },
    createActivityParser: () => ({
      parse(line) {
        const event = parseJsonRecord(line);
        if (event?.type === "error") {
          const message = eventError(event);
          return message
            ? [
                {
                  kind: "message",
                  summary: singleLine(message),
                  state: "failed",
                },
              ]
            : [];
        }
        if (
          event?.type !== "item.started" &&
          event?.type !== "item.completed"
        ) {
          return [];
        }
        const item = record(event.item);
        if (!item) return [];
        const started = event.type === "item.started";
        const activityItem =
          typeof item.id === "string" ? { item: item.id } : {};
        const state = started
          ? "started"
          : item.status === "failed" || item.error != null
            ? "failed"
            : "completed";
        let activity: Activity;
        if (item.type === "command_execution") {
          const command = text(item.command) ?? "";
          const detail = text(item.aggregated_output);
          const exitCode =
            typeof item.exit_code === "number" ? item.exit_code : "?";
          activity = started
            ? { kind: "command", summary: command, state: "started" }
            : {
                kind: "command",
                summary: `exit ${exitCode}: ${command}`,
                state: item.exit_code === 0 ? "completed" : "failed",
                ...(detail ? { detail } : {}),
              };
        } else if (item.type === "file_change" && !started) {
          const changes = Array.isArray(item.changes) ? item.changes : [];
          activity = {
            kind: "file_change",
            summary: changes
              .flatMap((change) => {
                const entry = record(change);
                return entry &&
                  typeof entry.kind === "string" &&
                  typeof entry.path === "string"
                  ? [`${entry.kind} ${entry.path}`]
                  : [];
              })
              .join(", "),
            state,
          };
        } else if (item.type === "mcp_tool_call") {
          const title = text(record(item.arguments)?.title) ?? text(item.title);
          activity = {
            kind: "tool",
            summary: `${text(item.server) ?? ""}.${text(item.tool) ?? ""}${title === undefined ? "" : ` — ${title}`}`,
            state,
          };
        } else if (item.type === "web_search") {
          const query = text(item.query);
          activity = {
            kind: "tool",
            summary: `web_search${query ? ` ${query}` : ""}`,
            state,
          };
        } else if (item.type === "agent_message" && !started) {
          const detail = nonEmpty(item.text);
          if (!detail) return [];
          activity = {
            kind: "message",
            summary: firstNonEmptyLine(detail),
            detail,
          };
        } else if (item.type === "error" && !started) {
          activity = {
            kind: "message",
            summary: text(item.message) ?? "",
            state: "failed",
          };
        } else {
          return [];
        }
        return [
          {
            ...activity,
            summary: singleLine(activity.summary),
            ...activityItem,
          },
        ];
      },
    }),
    version: () => readVersion(command),
  };
  return adapter;
}
