import { modelNameSchema } from "../config/schema.js";
import type { TokenUsage } from "../events/schema.js";
import { sumUsage } from "../events/usage.js";
import { agySkipsPermissions } from "./access.js";
import {
  addCounts,
  deniedTools,
  effortArgs,
  emptyResponseMessage,
  errorText,
  events,
  firstNonEmptyLine,
  modelArgs,
  nonEmpty,
  parseJsonRecord,
  type RecordValue,
  readModelList,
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
  Adapter,
  AdapterOptions,
  AgentInvocation,
  StreamParserOptions,
} from "./types.js";

export function parseAgyModels(output: string): string[] {
  const models = new Set<string>();
  for (const line of output.split(/\r?\n/)) {
    const tab = line.indexOf("\t");
    if (tab < 0) continue;
    const parsed = modelNameSchema.safeParse(line.slice(0, tab));
    if (parsed.success) models.add(parsed.data);
  }
  return [...models];
}

/** agy's input excludes cache reads; fenrir's input includes them. */
function agyCounts(raw: RecordValue): TokenUsage {
  return tokenCounts({
    input_tokens: addCounts(raw.input_tokens, raw.cache_read_tokens),
    cached_input_tokens: raw.cache_read_tokens,
    output_tokens: raw.output_tokens,
    reasoning_tokens: raw.thinking_tokens,
  });
}

/** A denied call ends the attempt without a final message, so the agent must not try. */
const deniedCalls = `## Limits of this session

- You cannot run shell commands.
- You cannot read files outside your worktree.

A call that needs either is denied and ends this session without a result. This applies even where other instructions ask for it. Use your file reading tools inside the worktree, and say in your final message what you could not check.`;

export function createAgyAdapter(command = "agy"): Adapter {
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
      "--output-format",
      "stream-json",
      ...(sessionId ? ["--conversation", sessionId] : []),
      "-p",
      prompt,
    ];
  }

  function invocation(
    prompt: string,
    opts?: AdapterOptions,
    sessionId?: string,
  ): AgentInvocation {
    return {
      argv: [
        ...build("", opts, sessionId).slice(0, -2),
        "--input-format",
        "stream-json",
      ],
      stdin: `${JSON.stringify({ event: "user", message: { content: prompt } })}\n`,
    };
  }

  const adapter: Adapter = {
    kind: "agy",
    command,
    limits: (launchArgs) =>
      agySkipsPermissions(launchArgs) ? undefined : deniedCalls,
    testedVersionRange: "=1.5.15 || =1.5.18 || =1.5.23",
    buildCommand: build,
    buildResume(sessionId, prompt, opts) {
      requireSessionId(sessionId);
      return build(prompt, opts, sessionId);
    },
    buildInvocation: invocation,
    buildResumeInvocation(sessionId, prompt, opts) {
      requireSessionId(sessionId);
      return invocation(prompt, opts, sessionId);
    },
    parseSessionId(stream) {
      for (const event of events(stream)) {
        const nested =
          event.event === "step_update"
            ? record(event.step_update)
            : event.event === "result"
              ? record(event.result)
              : undefined;
        const id =
          nonEmpty(nested?.conversation_id) ?? nonEmpty(event.conversation_id);
        if (id) return id;
      }
      return null;
    },
    parseResult(exitCode, output) {
      const records = events(output).reverse();
      const terminal = records.find((event) => event.event === "result");
      const result = terminal
        ? record(terminal.result)
        : records.find((event) => "status" in event || "response" in event);
      const response = nonEmpty(result?.response);
      const error = errorText(result?.error);
      return {
        ok: exitCode === 0 && result?.status === "SUCCESS" && !!response,
        finalMessage:
          response ??
          (error ||
            (!result && exitCode !== 0 ? output.trim() : "") ||
            emptyResponseMessage(
              "agy",
              deniedTools(result?.denied_actions, "display_name"),
            )),
      };
    },
    createStreamParser(options: StreamParserOptions = {}) {
      const activityParser = adapter.createActivityParser();
      const steps = new Map<number, TokenUsage>();
      const report = usageReporter();
      return {
        parse(line) {
          const activities = activityParser.parse(line);
          const event = parseJsonRecord(line);
          const step =
            event?.event === "step_update"
              ? record(event.step_update)
              : undefined;
          const stepUsage = record(step?.usage);
          if (step && stepUsage && typeof step.step_index === "number") {
            // Finished model steps report this attempt's deltas. A step
            // without counts must not block the result fallback.
            const counts = agyCounts(stepUsage);
            if (Object.keys(counts).length === 0) return { activities };
            steps.set(step.step_index, counts);
            const usage = report(sumUsage([...steps.values()]) ?? {});
            return usage ? { activities, usage } : { activities };
          }
          const result =
            event?.event === "result" ? record(event.result) : undefined;
          const resultUsage = record(result?.usage);
          if (resultUsage && steps.size === 0) {
            // The result covers the whole conversation, earlier attempts included.
            const usage = report(
              subtractUsage(agyCounts(resultUsage), options.baseline),
            );
            return usage ? { activities, usage } : { activities };
          }
          return { activities };
        },
      };
    },
    createActivityParser() {
      const responses = new Map<number, string>();
      return {
        parse(line) {
          const event = parseJsonRecord(line);
          if (event?.event !== "step_update") return [];
          const step = record(event.step_update);
          if (!step || typeof step.step_index !== "number") return [];
          const index = step.step_index;
          const item = String(index);
          if (step.step_type === "agent_response") {
            const detail =
              (responses.get(index) ?? "") + (text(step.text_delta) ?? "");
            if (step.state !== "DONE") {
              responses.set(index, detail);
              return [];
            }
            responses.delete(index);
            return nonEmpty(detail)
              ? [
                  {
                    kind: "message",
                    summary: firstNonEmptyLine(detail),
                    detail,
                    item,
                  },
                ]
              : [];
          }
          if (step.step_type !== "tool" || typeof step.tool_name !== "string")
            return [];
          const name = step.tool_name;
          const info = record(step.tool_info);
          const parameters = record(info?.parameters);
          const file = ["TargetFile", "AbsolutePath", "Path", "File"]
            .map((key) => text(parameters?.[key]))
            .find((value) => value !== undefined);
          const command = name === "run_command";
          const fileChange = [
            "write_to_file",
            "replace_file_content",
            "multi_replace_file_content",
            "sed_file",
            "notebook_edit",
          ].includes(name);
          const detail =
            step.state !== "ACTIVE" ? text(info?.output) : undefined;
          return [
            {
              kind: command ? "command" : fileChange ? "file_change" : "tool",
              summary: singleLine(
                command
                  ? (text(parameters?.CommandLine) ?? "")
                  : `${name}${file === undefined ? "" : ` ${file}`}`,
              ),
              state:
                step.state === "ACTIVE"
                  ? "started"
                  : step.state === "DONE"
                    ? "completed"
                    : "failed",
              item,
              ...(detail ? { detail } : {}),
            },
          ];
        },
      };
    },
    version: () => readVersion(command),
    listModels: async (cwd) =>
      parseAgyModels(await readModelList(command, cwd)),
  };
  return adapter;
}
