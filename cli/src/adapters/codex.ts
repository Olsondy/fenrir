import {
  emptyResponseMessage,
  errorText,
  events,
  nonEmpty,
  readVersion,
  record,
  requireSessionId,
  text,
} from "./shared.js";
import type { Adapter, AdapterOptions } from "./types.js";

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
      "--json",
      "-o",
      opts.outputFile,
      "--",
      prompt,
    ];
  }

  return {
    kind: "codex",
    command,
    testedVersionRange: "=0.171.0",
    buildCommand: build,
    buildResume(sessionId, prompt, opts) {
      requireSessionId(sessionId);
      return build(prompt, opts, sessionId);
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
      for (const event of events(output)) {
        if (event.type === "turn.started") {
          completed = false;
          failed = false;
          finalMessage = "";
          failureMessage = "";
        } else if (event.type === "item.completed") {
          const item = record(event.item);
          if (item?.type === "agent_message") {
            finalMessage = text(item.text) ?? "";
          }
        } else if (event.type === "turn.completed") {
          completed = true;
        } else if (event.type === "turn.failed" || event.type === "error") {
          failed = true;
          failureMessage = errorText(event.error) || errorText(event.message);
        }
      }
      const message = nonEmpty(finalMessage);
      return {
        ok: exitCode === 0 && completed && !failed && !!message,
        finalMessage:
          message ||
          failureMessage ||
          (exitCode !== 0 ? output.trim() : emptyResponseMessage("codex")),
      };
    },
    createActivityParser: () => ({ parse: () => [] }),
    version: () => readVersion(command),
  };
}
