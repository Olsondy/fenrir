import {
  deniedTools,
  emptyResponseMessage,
  events,
  nonEmpty,
  readVersion,
  requireSessionId,
} from "./shared.js";
import type { Adapter, AdapterOptions } from "./types.js";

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
    testedVersionRange: "=2.1.332",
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
    createActivityParser: () => ({ parse: () => [] }),
    version: () => readVersion(command),
  };
}
