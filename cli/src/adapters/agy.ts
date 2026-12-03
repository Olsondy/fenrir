import {
  deniedTools,
  emptyResponseMessage,
  errorText,
  events,
  firstNonEmptyLine,
  nonEmpty,
  parseJsonRecord,
  readVersion,
  record,
  requireSessionId,
  singleLine,
  text,
} from "./shared.js";
import type { Adapter, AdapterOptions } from "./types.js";

export function createAgyAdapter(command = "agy"): Adapter {
  function build(
    prompt: string,
    opts: AdapterOptions = {},
    sessionId?: string,
  ) {
    return [
      command,
      ...(opts.launchArgs ?? []),
      "--output-format",
      "stream-json",
      ...(sessionId ? ["--conversation", sessionId] : []),
      "-p",
      prompt,
    ];
  }

  return {
    kind: "agy",
    command,
    testedVersionRange: "=1.5.15 || =1.5.18 || =1.5.23",
    buildCommand: build,
    buildResume(sessionId, prompt, opts) {
      requireSessionId(sessionId);
      return build(prompt, opts, sessionId);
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
  };
}
