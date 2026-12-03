# Task card 1: activity parsers and agy stream-json

Run: run-events · Branch: feat/run-events · Plan: .fenrir/runs/run-events/plan.md (summary below; you cannot read it)

## Goal

fenrir's monitor will feed every complete stdout line of a running agent to that agent's adapter and record the result as `agent.activity` events, so a user can see what each agent is doing while it works (ADR 0002). Implement `createActivityParser()` for the codex, claude and agy adapters, and switch the agy adapter from `--output-format json` to `--output-format stream-json`. The host is writing the event log and monitor integration in parallel; you only touch the adapters and their tests.

## Interface (fixed)

Already committed in `cli/src/adapters/types.ts` (do not change it):

```ts
export type ActivityKind = "command" | "file_change" | "tool" | "message";
export interface Activity {
  kind: ActivityKind;
  summary: string;      // one line; the event writer truncates, adapters do not
  detail?: string;      // optional longer text; omit when empty
  item?: string;        // vendor id linking start and end of one action
  state?: "started" | "completed" | "failed";
}
export interface ActivityParser { parse(line: string): Activity[] }
interface Adapter { /* existing */ createActivityParser(): ActivityParser }
```

Each adapter currently returns a stub `createActivityParser: () => ({ parse: () => [] })`. Replace the stubs.

Rules for every parser:

- `parse` gets one complete line without its newline (may end in `\r`; trim it). Blank, non-JSON, truncated or unrecognized lines return `[]` and never throw.
- Never emit reasoning or thinking text (codex `reasoning` items, claude `thinking` / `redacted_thinking` blocks).
- `summary` is a single line: collapse newlines to spaces. Put multi-line text in `detail`.
- Each call to `createActivityParser()` returns an independent parser (state is per agent attempt).

### codex (`exec --json`), stateless

Recording: `cli/test/fixtures/adapters/codex-activity.txt` (0.173.0).

| line | activity |
| --- | --- |
| `item.started`, item `command_execution` | `command`, summary = `item.command`, `state:"started"`, `item` = item id |
| `item.completed`, item `command_execution` | `command`, summary = `exit <exit_code>: <command>` (`exit ?` when null), `state` = `"completed"` if `exit_code === 0`, else `"failed"`; `detail` = `aggregated_output` when non-empty |
| `item.completed`, item `file_change` | `file_change`, summary = `changes` as `<kind> <path>` joined by `, `, `state:"completed"` |
| `item.started` / `item.completed`, item `mcp_tool_call` | `tool`, summary = `<server>.<tool>` plus ` — <title>` when `arguments.title` or `title` is a string; started → `started`; completed → `failed` if `status === "failed"` or `error` is non-null, else `completed` |
| `item.started` / `item.completed`, item `web_search` | `tool`, summary = `web_search` plus ` <query>` when present; same states |
| `item.completed`, item `agent_message` | `message`, summary = first non-empty line of `text`, `detail` = full `text` |
| `item.completed`, item `error` | `message`, summary = `message`, `state:"failed"` |
| anything else (`thread.started`, `turn.*`, `reasoning`, `item.updated`, other item types) | `[]` |

A `file_change` shape from a 0.173.0 worker log (path replaced) for a guard test:
`{"type":"item.completed","item":{"id":"item_12","type":"file_change","changes":[{"path":"C:\\work\\example\\cli\\test\\a.test.ts","kind":"add"},{"path":"C:\\work\\example\\cli\\vitest.config.ts","kind":"update"}],"status":"completed"}}`

### claude (`-p --verbose --output-format stream-json`), stateless

Recording: `cli/test/fixtures/adapters/claude-activity.txt` (2.1.327, Windows: commands use the `PowerShell` tool).

- `type:"assistant"`: one activity per `message.content[]` block, in order:
  - `text` with non-blank text → `message` (summary first non-empty line, detail full text);
  - `tool_use` named `Bash` or `PowerShell` → `command`, summary = `input.command`;
  - `tool_use` named `Edit`, `Write`, `MultiEdit` or `NotebookEdit` → `file_change`, summary = `<tool> <input.file_path or input.notebook_path>`;
  - other `tool_use` → `tool`, summary = tool name plus the first string among `input.file_path`, `input.path`, `input.pattern`, `input.url`, `input.query`, `input.description` when present;
  - every `tool_use` activity: `state:"started"`, `item` = block `id`;
  - `thinking`, `redacted_thinking`, other blocks → nothing.
- `type:"user"`: one activity per `message.content[]` block of type `tool_result`: `kind:"tool"`, summary = `result`, `item` = `tool_use_id`, `state` = `"failed"` if `is_error === true`, else `"completed"`.
- Everything else (`system`, `result`, `rate_limit_event`, `stream_event`) → `[]`.

### agy (`--output-format stream-json`), stateful

Recordings (1.5.23): `agy-stream-success.txt` (one `read_file` tool call), `agy-stream-command.txt` (one `run_command`), `agy-stream-failure.txt` (startup failure, exit 1). Line shapes:

- `{"event":"init","conversation_id":…,"init":{…}}`
- `{"event":"step_update","step_update":{"conversation_id":…,"step_index":N,"state":"ACTIVE"|"DONE",…,"step_type":"user_input"|"agent_response"|"tool",…}}`
  - tool steps carry `tool_name` and `tool_info.{name,parameters,output}`, one `ACTIVE` line then one `DONE` line;
  - `agent_response` text arrives as `text_delta` chunks over several lines; the `DONE` line carries only the last chunk; a response step may have no text at all.
- `{"event":"result","result":{"conversation_id":…,"status":"SUCCESS"|"ERROR","response":…,"error"?:…,…}}`

Activity:

- tool step: `run_command` → `command`, summary = `parameters.CommandLine`; `write_to_file`, `replace_file_content`, `multi_replace_file_content`, `sed_file`, `notebook_edit` → `file_change`, summary = `<tool_name> <first string among parameters.TargetFile, parameters.AbsolutePath, parameters.Path, parameters.File>` (tool name alone if none); any other tool → `tool`, summary = tool name plus the same path lookup. `state`: `ACTIVE` → `started`, `DONE` → `completed`, any other value → `failed`. `item` = `String(step_index)`. `detail` = `tool_info.output` on non-`ACTIVE` lines when it is a non-empty string.
- `agent_response`: buffer `text_delta` per `step_index`; on that step's `DONE` line emit one `message` with the buffered text (summary first non-empty line, detail full text), or nothing if the text is blank. Drop the buffer after emitting.
- `init`, `user_input`, `result`, anything else → `[]`.

### agy stream-json result parsing

- `buildCommand` / `buildResume`: `--output-format stream-json` in place of `json`; argument order otherwise unchanged.
- `parseSessionId(stream)`: first non-empty `conversation_id` from an `init` line, a `step_update.conversation_id`, a `result.result.conversation_id`, or (compatibility) a top-level `conversation_id`. Empty strings are ignored. Must work on accumulated stdout whose last line is incomplete.
- `parseResult(exitCode, output)`: the result object is the `result` field of the last `{"event":"result"}` line; if there is none, fall back to the old json format (a top-level record with `status` / `response`, including pretty-printed JSON, as today). Then the existing rules: `ok` = exit 0 && `status === "SUCCESS"` && non-blank `response`; `finalMessage` = `response`, else `error`, else raw output when there is no result and exit ≠ 0, else `emptyResponseMessage("agy", deniedTools(result.denied_actions, "display_name"))`.
- Do not change `testedVersionRange`; the host updates it after a live smoke run.

## Acceptance criteria

- `createActivityParser()` implemented for codex, claude and agy as above; stubs gone.
- Tests per recording, asserting the exact activity list:
  - `codex-activity.txt`: two command pairs (started, then failed with `exit -1`), one `mcp_tool_call` pair, two messages; plus the `file_change` guard line above.
  - `claude-activity.txt`: `Read` → tool started, its result completed; `PowerShell` → command started, its result completed; one message `Smoke Project`.
  - `agy-stream-success.txt`: `read_file` started and completed, one message `Smoke Project`; `agy-stream-command.txt`: `run_command` started and completed (`summary: "git status"`), one message; `agy-stream-failure.txt`: `[]`.
- Guard tests: blank, non-JSON and truncated lines → `[]` for every adapter; claude `thinking` blocks and codex `reasoning` items → `[]`; a multi-line message keeps a single-line summary; agy deltas for two interleaved `step_index` values stay separate; two parsers from the same adapter do not share state; a `\r`-terminated line parses.
- agy: the argv contract tests expect `stream-json`; `parseSessionId` and `parseResult` pass on the stream recordings (success ok with `Smoke Project`; failure not ok with the `unknown agent` error as final message) and still pass on the old json recordings and pretty-printed json.
- Fixtures: rename the old json recordings to `agy-json-success.txt` / `agy-json-failure.txt` and the stream recordings to `agy-success.txt`, `agy-failure.txt`, `agy-command.txt` (`git mv`), so `fixture("agy", "success")` is the stream format; update every reference. Update `cli/test/fixtures/adapters/README.md`: one row per file with CLI version and capture (`agy-*`: 1.5.23, `-p --output-format stream-json`; `claude-activity.txt`: 2.1.327, `Read` + `PowerShell` tool calls; `codex-activity.txt`: 0.173.0, `exec --json`, sandboxed command failures; keep the old rows for the `agy-json-*` files).
- The existing "empty response" tests keep passing; where a test exempted agy because it could not stream (`if (kind !== "agy")`), remove the exemption if it now applies to agy too.
- `cli/test/fixtures/fake-agent.cjs` still emits the old agy json format; agy parsing must keep accepting it (the host switches it later).

## Change together

- `cli/src/adapters/shared.ts`: put helpers shared by parsers here (e.g. parse one JSON line safely, first non-empty line), not three copies.
- `cli/test/adapters.test.ts`: argv contract, recordings, guards, and the `live adapter smoke` block: also assert that the live stream yields at least one activity from `createActivityParser()` (that block only runs with `FENRIR_LIVE_SMOKE=1`; do not run it).
- Fixture README as above.

## Files

- Yours: `cli/src/adapters/agy.ts`, `cli/src/adapters/claude.ts`, `cli/src/adapters/codex.ts`, `cli/src/adapters/shared.ts`, `cli/test/adapters.test.ts`, `cli/test/fixtures/adapters/**`.
- Not yours: `cli/src/adapters/types.ts`, `cli/src/adapters/index.ts` (fixed interface), everything under `cli/src/run/`, `cli/src/commands/`, `cli/src/events/`, `cli/src/cli.ts`, `cli/test/fixtures/fake-agent.cjs`, other tests, docs, skills. The host edits these in parallel.
- Do not commit, push or install anything.

## Verification you may run

From the worktree root, if your sandbox allows it:

- `pnpm --dir cli exec vitest run test/adapters.test.ts`
- `pnpm lint`
- `pnpm type-check`

If a command cannot run in your sandbox, say so in your final message; do not claim it passed. Test waits must derive from `cli/test/helpers/timing.ts` (literal timeouts are rejected by `cli/test/timing.test.ts`).

## Context

- Read first: `AGENTS.md`, `cli/src/adapters/*.ts`, `cli/test/adapters.test.ts`, the recordings above.
- Code comments and identifiers in English. No new dependencies. Use `zod`-based helpers already in `shared.ts` (`record`, `text`, `nonEmpty`) for untyped JSON.
- Final message: what you changed per file, the activity lists your tests assert per recording, the commands you ran and their results (or why they could not run).
