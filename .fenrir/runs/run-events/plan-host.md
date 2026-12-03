# Host plan: run events, tasks and agent activity (ADR 0002 delivery 1)

Run `run-events`, branch `feat/run-events`, mode **lite** (one CLI package, one host can hold it; the only fixed-interface piece goes to the worker).

## Facts gathered before planning

- Live `agy 1.5.23 --output-format stream-json` recordings (scratch dir, this session):
  - `{"event":"init","conversation_id":…,"init":{cwd,tools[],permission_mode}}`
  - `{"event":"step_update","step_update":{conversation_id,step_index,state:"ACTIVE"|"DONE",step_type:"user_input"|"agent_response"|"tool",…}}`
    - tool steps: `tool_name`, `tool_info.{name,parameters,output}`; one ACTIVE line then one DONE line per tool call (`run_command` → `parameters.CommandLine`, `read_file` → `parameters.Path`).
    - agent_response: text arrives as `text_delta` chunks over several ACTIVE lines; the DONE line carries only the last chunk. A response step without text exists (model went straight to a tool).
  - `{"event":"result","result":{conversation_id,status:"SUCCESS"|"ERROR",response,error?,finished_reason?,…}}`
  - Startup failure (`--agent no-such-agent`): exit 1, a single `result` line with `status:"ERROR"`, empty `conversation_id`, and the error also on stderr.
  - `git status` ran successfully in headless mode in two recordings (in and outside a Git repository); no denial recording could be produced.
- Codex 0.173.0 (previous run's worker log): `item.started` / `item.completed` with `item.type` in `command_execution` (`command`, `exit_code`, `status`), `file_change` (`changes[].{path,kind}`), `mcp_tool_call` (`server`, `tool`, `arguments`, `title`, `status`), `agent_message` (`text`), `error`.
- Claude stream-json without partial messages: whole `assistant` messages with `content[]` blocks (`text`, `tool_use{id,name,input}`, `thinking`); `user` messages carry `tool_result{tool_use_id,is_error}`.
- The monitor (`cli/src/run/worker.ts`) already accumulates stdout per chunk; nothing splits lines yet.

## Goal

Every run writes `.fenrir/runs/<id>/events.jsonl`: CLI lifecycle, normalized agent activity while agents run, and host task/phase records. The host can register tasks and phases with `fenrir task` / `fenrir mark`, and the `fenrir` skill tells it when. agy streams. The board (delivery 2–4) is out of scope; this produces the data it reads.

## Interfaces

### Event log (`cli/src/events/`)

One JSON object per line, appended. Common fields: `at` (UTC ISO), `run`, `source` (`cli` | `agent` | `host`), `type`.

| type | source | fields |
| --- | --- | --- |
| `agent.dispatched` | cli | `agent`, `attempt`, `role`, `kind`, `branch`, `task` (nullable), `resume` (bool) |
| `agent.started` | cli | `agent`, `attempt`, `pid` (nullable), `error` (spawn failure, optional) |
| `agent.session` | cli | `agent`, `attempt`, `session_id` |
| `agent.exited` | cli | `agent`, `attempt`, `status` (`succeeded`/`failed`), `exit_code`, `recovered` (bool: watch's stale recovery) |
| `agent.reported` | cli | `agent`, `attempt` |
| `agent.activity` | agent | `agent`, `attempt`, `kind` (`command`/`file_change`/`tool`/`message`), `summary` (one line, ≤ 200 chars), `detail` (optional, ≤ 4 KB), `item` (optional vendor item id), `state` (optional `started`/`completed`/`failed`) |
| `task.added` | host | `task`, `title`, `owner`, `after[]` |
| `task.status` | host | `task`, `status`, `note?`, `ref?` |
| `phase` | host | `phase` (`plan`/`signoff`/`build`/`review`/`ci`/`merge`), `note?` |

- zod schemas (discriminated union on `type`) in `events/schema.ts`; one `appendEvent(root, run, event)` writer and one `readEvents(root, run)` reader that skips unparsable lines (a torn last line while a writer is mid-append).
- Writes: one `write` of one complete line per event on an `O_APPEND` handle; no state lock (monitors append many activity lines per second; `state.lock` would contend with dispatch/watch, see #17). Host `task add/set` validate under `withRunLock` so duplicate ids and unknown ids are checked against a stable log. Transient Windows `EPERM/EBUSY` go through `retryTransient`.
- Monitor keeps one append stream per agent for activity; a write error there appends one diagnostic to the agent log and stops activity for that agent; it never kills the agent (activity is observability). Lifecycle writes in dispatch, task and mark fail the command.
- `attempt`: new `attempt` field on the agent record = the uuid already used in `final_message_file` (optional in the schema, so older `run.json` stays readable); new `task` field (nullable, optional).

### Task reducer (`cli/src/events/tasks.ts`)

Pure `reduceTasks(events) → Task[]` with `{id,title,owner,after,status,note,ref,attempts:[{agent,attempt,status}]}`:

- `task.added` → `planned`, or `ready` once every `after` task is `done` (re-evaluated for tasks still `planned`/`ready`).
- `agent.dispatched` with a task → `running`; `agent.exited` (either status) → `checking`: the host decides between `done`, `rework`, `failed`.
- `task.status` → that status; the last event wins.

Used by `task` command validation, by `status`, and later by the board.

### Commands

- `fenrir task add --run <id> <task> --title <text> --owner <who> [--after <task>...]`
  - `<task>` validated like run ids; duplicate id → error; every `--after` must exist; owner is `host`, `user` or a role in `.agents/fenrir.yaml`.
- `fenrir task set --run <id> <task> <status> [--note <text>] [--ref <path>]`
  - status from the ADR table; `failed` / `dropped` require `--note`; unknown task → error naming `fenrir task add`.
- `fenrir mark --run <id> <phase> [--note <text>]`, phase from the fixed list.
- `fenrir dispatch … --task <id>`: the task must exist in the run; on `--resume` the task defaults to the previous attempt's task, and a different `--task` is an error.
- `fenrir status`: additive `tasks` (JSON) and a task table (text) when the run has tasks; unchanged output otherwise.
- `--run` behaves as in `status` / `watch` (defaults to `.fenrir/current-run`); `task` and `mark` on a run with no `run.json` create the run directory but no `run.json`, and `status` / `watch` accept a run with events but no agents.

### Adapter

```ts
export type ActivityKind = "command" | "file_change" | "tool" | "message";
export interface Activity {
  kind: ActivityKind;
  summary: string;
  detail?: string;
  item?: string;
  state?: "started" | "completed" | "failed";
}
export interface ActivityParser {
  /** One complete stdout line (no newline); unrecognized lines return []. */
  parse(line: string): Activity[];
}
interface Adapter { /* existing */ createActivityParser(): ActivityParser }
```

A factory instead of a bare `parseActivity(line)`: agy streams message text as deltas across lines, so its parser buffers per `step_index` and emits one `message` when the step is DONE. Codex and Claude parsers are stateless. Reasoning/thinking content is never emitted (ADR settled at review). Truncation of `summary`/`detail` is done once in the monitor, not per adapter.

Mapping:

- **codex**: `command_execution` started/completed → `command` (`summary` = command, `state` from status, exit code in summary on completion); `file_change` → `file_change` (`kind path` list); `mcp_tool_call`, `web_search` → `tool`; `agent_message` → `message`; `error` items → `message` with `state:"failed"`; `reasoning` → nothing.
- **claude**: `assistant.content[]`: `text` → `message`; `tool_use` `Bash` → `command`, `Edit`/`Write`/`MultiEdit`/`NotebookEdit` → `file_change`, other → `tool` (`state:"started"`, `item` = tool_use id); `user.content[].tool_result` → `state:"completed"`/`"failed"` for that item; `thinking` → nothing.
- **agy**: `step_update` tool steps: `run_command` → `command` (`CommandLine`), file-writing tools (`write_to_file`, `replace_file_content`, `multi_replace_file_content`, `sed_file`, `notebook_edit`) → `file_change`, other → `tool`; ACTIVE → `started`, DONE → `completed`, any other state → `failed`; `item` = step index. agent_response deltas buffered and emitted as one `message` on DONE (none if empty). `init`, `user_input`, `result` → nothing (lifecycle covers them).

### agy stream-json

- `build` passes `--output-format stream-json`.
- `parseSessionId`: `conversation_id` from `init`, any `step_update`, or `result.result`; empty string ignored.
- `parseResult`: last `event:"result"` record's `result` object; keep accepting the old top-level `json` record so a mixed or older stream still parses. `ok` = exit 0, `status:"SUCCESS"`, non-empty `response`. Failure message: `error`, else raw output on non-zero exit without a result, else the empty-response diagnostic (`denied_actions` read from the result object).
- `testedVersionRange` adds `=1.5.23` only after the live smoke dispatch passes; the old pins stay because the parser still accepts their format.

### Monitor (`cli/src/run/worker.ts`)

- Split stdout into lines (keep the partial tail; strip `\r`), feed each to the adapter's parser, append `agent.activity` events. The final partial line is fed at close.
- Emit `agent.started` after the startup state write (or with `error` on spawn failure), `agent.session` when a session id is first recorded, `agent.exited` after the final state write.
- `watch` emits `agent.reported` inside its lock after setting `reported_at`, and `agent.exited` with `recovered:true` in stale recovery.
- `dispatch` emits `agent.dispatched` inside its lock before starting the monitor.

### Tracking guard (`runs.track: true`)

`excludeRuns` always adds `/.fenrir/runs/*/events.jsonl` to the common `info/exclude` (both track modes), so `git add` of a run directory in any worktree skips the event log. The skill's step 6 copy excludes it as well. The rest of #21 (run.json, logs, messages, path scrubbing) stays in #21.

## Changes

| File | Change | Owner |
| --- | --- | --- |
| `cli/src/adapters/types.ts` | `Activity`, `ActivityParser`, `createActivityParser` on `Adapter` | host, committed before the worker card |
| `cli/src/adapters/{agy,claude,codex}.ts`, `shared.ts` | parsers; agy stream-json build/session/result | worker card |
| `cli/test/adapters.test.ts`, `cli/test/fixtures/adapters/*` (+ README table) | parser tests per fixture; agy fixtures replaced | fixtures recorded by host, tests by worker |
| `cli/test/fixtures/fake-agent.cjs` | agy branch emits stream-json; all kinds emit one command / file change / message line so dispatch tests see activity | host |
| `cli/src/events/{schema,log,tasks}.ts` | schema, append/read, reducer | host |
| `cli/src/commands/{task,mark}.ts`, `cli/src/cli.ts` | new commands | host |
| `cli/src/commands/dispatch.ts` | `--task`, `attempt`/`task` fields, dispatched event, exclude rule | host |
| `cli/src/run/worker.ts`, `cli/src/run/store.ts` | lifecycle + activity events; new optional agent fields | host |
| `cli/src/commands/watch.ts`, `status.ts` | reported / recovered events; tasks in status | host |
| `cli/test/events.test.ts`, `task.test.ts`, `dispatch.test.ts` | log, reducer, commands, lifecycle sequence | host |
| `cli/test/skills.test.ts` | understand subcommands (`fenrir task add --title`) when checking flags | host |
| `docs/cli.md` | event log, `task`, `mark`, `dispatch --task`, agy stream format, exclude rule | host |
| `skills/fenrir/SKILL.md` (+ `templates/task-card.md` if it names commands) | when to `task add` (at sign-off, from the split of work; later corrections and review cycles), `task set`, `mark`, `dispatch --task`; step 6 copy excludes `events.jsonl` | host |

## Split of work

- **Worker card 1** (codex): the three activity parsers and the agy stream-json switch in `cli/src/adapters/**`, with tests against host-recorded fixtures. Fixed interface (types.ts above), pure functions, no back-and-forth.
- **Host**: everything else. The host records fixtures (agy already recorded; codex and claude: one short live prompt each that reads a file and runs one command) and commits them with `types.ts` before the card is dispatched.

## Acceptance criteria

1. A dispatch with the fake agent writes, in order, `agent.dispatched`, `agent.started`, `agent.session`, ≥1 `agent.activity`, `agent.exited`; `watch` adds `agent.reported`; a resume adds a new attempt with the same task.
2. Parsers: each recorded fixture yields the expected activity list; reasoning/thinking produces nothing; unknown and malformed lines produce `[]`; agy deltas become one message.
3. agy: `parseSessionId`/`parseResult` pass on new stream fixtures (success with a tool call, startup failure) and still on the old json fixtures.
4. `task add/set` and `mark` reject unknown/duplicate tasks, unknown `--after`, invalid status/phase, `failed`/`dropped` without a note, unknown owner; the reducer gives `planned` → `ready` → `running` → `checking` → `done` for a dispatched task.
5. 20 concurrent appenders (separate processes) produce only valid, complete lines.
6. Runs without `events.jsonl` (e.g. `dispatch-flaky`) still work with `status` and `watch`; status output is unchanged for runs without tasks.
7. `git status` in the main checkout and a linked worktree does not show `events.jsonl` with `runs.track: true`.
8. Live smoke: one real agy dispatch (tiny prompt) through the new build shows activity events while it runs and parses its result; review dispatches of this run use the new build and are recorded with events.
9. `skills.test.ts` passes with the new commands in the skill; `pnpm lint`, `pnpm type-check`, `pnpm test`, `pnpm build`, `git diff --check` pass; CI green on Ubuntu and Windows.

## Verification

`pnpm lint && pnpm type-check && pnpm test && pnpm build`, scoped `pnpm --dir cli exec vitest run test/events.test.ts test/task.test.ts test/adapters.test.ts test/dispatch.test.ts` during work, live agy smoke via `node .worktree/feat/run-events/cli/dist/cli.js dispatch …`.

## Out of scope

`fenrir board` and any UI (delivery 2–4); GitHub tickets as tasks; long-input transport and review inputs (#20); tracked-set path scrubbing beyond excluding `events.jsonl` (#21); the state lock across `git worktree add` (#17).

## Risks

- agy step states other than ACTIVE/DONE and the location of `denied_actions` in the stream are unrecorded → treated as `failed` / read from the result object; covered by guard tests, not claimed as recordings.
- Vendor streams change between versions → fixtures + live smoke, as for result parsing.
- Concurrent appends on Windows: `O_APPEND` single writes are atomic for offset; the multi-process test (criterion 5) settles it on both CI platforms.
