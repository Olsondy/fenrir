import {
  deniedTools,
  emptyResponseMessage,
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
import type { Activity, Adapter, AdapterOptions } from "./types.js";

export function createClaudeAdapter(command = "claude"): Adapter {
  function build(
    prompt: string,
    opts: AdapterOptions = {},
    sessionId?: string,
  ) {
    return [
      command,
      ...(opts.launchArgs ?? []),
      "-p",
      "--verbose",
      "--output-format",
      "stream-json",
      ...(sessionId ? ["--resume", sessionId] : []),
      "--",
      prompt,
    ];
  }

  return {
    kind: "claude",
    command,
    testedVersionRange: "=2.1.327 || =2.1.332",
    buildCommand: build,
    buildResume(sessionId, prompt, opts) {
      requireSessionId(sessionId);
      return build(prompt, opts, sessionId);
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
}
