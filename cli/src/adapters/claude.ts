import type { TokenUsage } from "../events/schema.js";
import { sumUsage } from "../events/usage.js";
import {
  addCounts,
  deniedTools,
  effortArgs,
  emptyResponseMessage,
  events,
  firstNonEmptyLine,
  modelArgs,
  nonEmpty,
  nonNegativeInteger,
  nonNegativeNumber,
  parseJsonRecord,
  type RecordValue,
  readVersion,
  record,
  requireSessionId,
  singleLine,
  subtractCost,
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

/** Claude's input excludes cache writes and reads; fenrir's input includes both. */
function claudeCounts(raw: RecordValue | undefined): TokenUsage {
  if (!raw) return {};
  return tokenCounts({
    input_tokens: addCounts(
      raw.input_tokens,
      raw.cache_creation_input_tokens,
      raw.cache_read_input_tokens,
    ),
    cached_input_tokens: raw.cache_read_input_tokens,
    output_tokens: raw.output_tokens,
    reasoning_tokens: record(raw.output_tokens_details)?.thinking_tokens,
  });
}

/** The context window of the current model, or of the only model used. */
function contextWindow(
  modelUsage: RecordValue | undefined,
  model: string | undefined,
): number | undefined {
  const entries = Object.values(modelUsage ?? {});
  const selected = model
    ? modelUsage?.[model]
    : entries.length === 1
      ? entries[0]
      : undefined;
  return nonNegativeInteger(record(selected)?.contextWindow);
}

export function createClaudeAdapter(command = "claude"): Adapter {
  function build(
    prompt: string,
    opts: AdapterOptions = {},
    sessionId?: string,
  ) {
    return [
      command,
      ...(opts.launchArgs ?? []),
      ...modelArgs("--model", opts.model),
      ...effortArgs(opts.effort),
      "-p",
      "--verbose",
      "--output-format",
      "stream-json",
      ...(sessionId ? ["--resume", sessionId] : []),
      "--",
      prompt,
    ];
  }

  const adapter: Adapter = {
    kind: "claude",
    command,
    testedVersionRange: "=2.1.327 || =2.1.332",
    buildCommand: build,
    buildResume(sessionId, prompt, opts) {
      requireSessionId(sessionId);
      return build(prompt, opts, sessionId);
    },
    buildInvocation(prompt, opts) {
      return { argv: build("", opts).slice(0, -2), stdin: prompt };
    },
    buildResumeInvocation(sessionId, prompt, opts) {
      requireSessionId(sessionId);
      return { argv: build("", opts, sessionId).slice(0, -2), stdin: prompt };
    },
    parseSessionId(stream) {
      for (const event of events(stream)) {
        if (event.type === "system" || event.type === "result") {
          const id = nonEmpty(event.session_id);
          if (id) return id;
        }
      }
      return null;
    },
    parseResult(exitCode, output) {
      const result = events(output)
        .reverse()
        .find((event) => event.type === "result");
      const errors = Array.isArray(result?.errors)
        ? result.errors
            .filter((error): error is string => typeof error === "string")
            .join("\n")
        : "";
      const response = nonEmpty(result?.result);
      return {
        ok:
          exitCode === 0 &&
          result?.subtype === "success" &&
          result.is_error === false &&
          !!response,
        finalMessage:
          response ??
          (errors ||
            (!result && exitCode !== 0 ? output.trim() : "") ||
            emptyResponseMessage(
              "claude",
              deniedTools(result?.permission_denials, "tool_name"),
            )),
      };
    },
    createStreamParser(options: StreamParserOptions = {}) {
      const activityParser = adapter.createActivityParser();
      const messages = new Map<string, TokenUsage>();
      const report = usageReporter();
      let model: string | undefined;
      let context: number | undefined;
      return {
        parse(line) {
          const activities = activityParser.parse(line);
          const event = parseJsonRecord(line);
          if (!event) return { activities };
          const message = record(event.message);
          const named =
            event.type === "system" && event.subtype === "init"
              ? nonEmpty(event.model)
              : event.type === "assistant"
                ? nonEmpty(message?.model)
                : undefined;
          const changed = named !== undefined && named !== model;
          if (named) model = named;
          let usage: TokenUsage | undefined;
          const messageUsage =
            event.type === "assistant" ? record(message?.usage) : undefined;
          if (messageUsage) {
            // One message repeats per content block with the same id and usage.
            const counts = claudeCounts(messageUsage);
            messages.set(
              nonEmpty(message?.id) ?? `line-${messages.size}`,
              counts,
            );
            context = counts.input_tokens ?? context;
            usage = report({
              ...(sumUsage([...messages.values()]) ?? {}),
              ...(context === undefined ? {} : { context_used: context }),
            });
          } else if (event.type === "result") {
            // The result's usage covers this attempt; its cost covers the session.
            // A result without counts (an error, say) keeps the messages' sum.
            const counts = claudeCounts(record(event.usage));
            const tokens =
              Object.keys(counts).length > 0
                ? counts
                : (sumUsage([...messages.values()]) ?? {});
            const cost = nonNegativeNumber(event.total_cost_usd);
            const size = contextWindow(record(event.modelUsage), model);
            usage = report({
              ...tokens,
              ...(context === undefined ? {} : { context_used: context }),
              ...(size === undefined ? {} : { context_size: size }),
              ...(cost === undefined
                ? {}
                : {
                    cost: subtractCost(
                      { amount: cost, currency: "USD" },
                      options.baseline,
                    ),
                  }),
            });
          }
          return {
            activities,
            ...(changed ? { model: named } : {}),
            ...(usage ? { usage } : {}),
          };
        },
      };
    },
    createActivityParser: () => ({
      parse(line) {
        const event = parseJsonRecord(line);
        if (event?.type !== "assistant" && event?.type !== "user") return [];
        const content = record(event.message)?.content;
        if (!Array.isArray(content)) return [];
        return content.flatMap((value): Activity[] => {
          const block = record(value);
          if (!block) return [];
          if (event.type === "user") {
            if (block.type !== "tool_result") return [];
            return [
              {
                kind: "tool",
                summary: "result",
                ...(typeof block.tool_use_id === "string"
                  ? { item: block.tool_use_id }
                  : {}),
                state: block.is_error === true ? "failed" : "completed",
              },
            ];
          }
          if (block.type === "text") {
            const detail = nonEmpty(block.text);
            return detail
              ? [
                  {
                    kind: "message",
                    summary: firstNonEmptyLine(detail),
                    detail,
                  },
                ]
              : [];
          }
          if (block.type !== "tool_use" || typeof block.name !== "string")
            return [];
          const name = block.name;
          const input = record(block.input);
          let kind: Activity["kind"] = "tool";
          let summary = name;
          if (name === "Bash" || name === "PowerShell") {
            kind = "command";
            summary = text(input?.command) ?? "";
          } else if (
            ["Edit", "Write", "MultiEdit", "NotebookEdit"].includes(name)
          ) {
            kind = "file_change";
            const file = text(input?.file_path) ?? text(input?.notebook_path);
            summary = `${name}${file === undefined ? "" : ` ${file}`}`;
          } else {
            const argument = [
              "file_path",
              "path",
              "pattern",
              "url",
              "query",
              "description",
            ]
              .map((key) => text(input?.[key]))
              .find((value) => value !== undefined);
            summary = `${name}${argument === undefined ? "" : ` ${argument}`}`;
          }
          return [
            {
              kind,
              summary: singleLine(summary),
              state: "started",
              ...(typeof block.id === "string" ? { item: block.id } : {}),
            },
          ];
        });
      },
    }),
    version: () => readVersion(command),
  };
  return adapter;
}
