import {
  errorText,
  events,
  nonEmpty,
  readVersion,
  requireSessionId,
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
      "json",
      ...(sessionId ? ["--conversation", sessionId] : []),
      "-p",
      prompt,
    ];
  }

  return {
    kind: "agy",
    command,
    testedVersionRange: "=1.5.15 || =1.5.18",
    buildCommand: build,
    buildResume(sessionId, prompt, opts) {
      requireSessionId(sessionId);
      return build(prompt, opts, sessionId);
    },
    parseSessionId(stream) {
      for (const event of events(stream)) {
        const id = nonEmpty(event.conversation_id);
        if (id) return id;
      }
      return null;
    },
    parseResult(exitCode, output) {
      const result = events(output).at(-1);
      return {
        ok:
          exitCode === 0 &&
          result?.status === "SUCCESS" &&
          typeof result.response === "string",
        finalMessage: nonEmpty(result?.response) ?? errorText(result?.error),
      };
    },
    version: () => readVersion(command),
  };
}
