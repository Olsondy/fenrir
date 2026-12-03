# Plan: run events, tasks and agent activity (ADR 0002 delivery 1)

Run `run-events`, branch `feat/run-events`, mode **lite**: one package, one requirement; the only fixed-interface piece (vendor parsers) goes to the worker. Inputs: `plan-host.md`, `plan-partner.md` (agy).

## Plan

### Goal

Every run writes `.fenrir/runs/<id>/events.jsonl` (CLI lifecycle, normalized agent activity while agents run, host task and phase records). The host registers tasks and phases with `fenrir task` / `fenrir mark`; the `fenrir` skill says when. agy streams (`--output-format stream-json`). This is the data layer the board (delivery 2–4) will read.

### Scope

1. Event log module: schema, append, read, task reducer.
2. Commands: `fenrir task add`, `fenrir task set`, `fenrir mark`, `fenrir dispatch --task`; tasks shown by `fenrir status`.
3. Lifecycle events from dispatch, monitor and watch; activity events from the monitor through a per-adapter activity parser.
4. agy switch to stream-json with new recorded fixtures and a live smoke run; tested version pins updated for every vendor whose live smoke passes.
5. Skill instructions for recording tasks and phases; `docs/cli.md`.

### Out of scope

`fenrir board` and any UI (delivery 2–4); GitHub tickets as tasks; long-input transport and review inputs (#20); path scrubbing of the tracked set beyond keeping `events.jsonl` out of Git (#21); the state lock across `git worktree add` (#17); load tests (#18); `skills/dev-sop-herdr/`.

### Recorded facts this plan relies on

- agy 1.5.23 stream-json (recorded live by the host): `init` (`conversation_id`), `step_update` (`step_index`, `state` ACTIVE/DONE, `step_type` user_input/agent_response/tool, `tool_name`, `tool_info.{parameters,output}`, `text_delta`), `result.result` (`status` SUCCESS/ERROR, `response`, `error`). Message text arrives as deltas across lines; the DONE line holds only the last chunk. Startup failure: exit 1, one `result` line with `status:"ERROR"`.
- Codex 0.173.0 (previous run's worker log): `item.started`/`item.completed` for `command_execution`, `file_change`, `mcp_tool_call`, `agent_message`, `error`.
- Claude 2.1.327 (recorded live): `assistant` `content[]` with `text`, `tool_use`; commands on Windows use the `PowerShell` tool, not `Bash`; results come back as `user` `tool_result` with `is_error`.
- `cli/test/dispatch.test.ts` "leaves Git exclusions unchanged with runs.track true" and `docs/cli.md` fix that `runs.track: true` does not touch `info/exclude`.

### Interfaces

**Event line**: `{at, run, source: "cli"|"agent"|"host", type, ...}`; zod discriminated union in `cli/src/events/schema.ts`.

| type | source | fields |
| --- | --- | --- |
| `agent.dispatched` | cli | `agent`, `attempt`, `role`, `kind`, `branch`, `task` (nullable), `resumed` |
| `agent.started` | cli | `agent`, `attempt`, `pid` |
| `agent.session` | cli | `agent`, `attempt`, `session_id` |
| `agent.exited` | cli | `agent`, `attempt`, `status`, `exit_code`, `recovered` (watch's stale recovery) |
| `agent.reported` | cli | `agent`, `attempt` |
| `agent.activity` | agent | `agent`, `attempt`, `kind` (`command`/`file_change`/`tool`/`message`), `summary` (one line, ≤ 240 chars), `detail?` (≤ 4 KB), `item?` (vendor item id), `state?` (`started`/`completed`/`failed`) |
| `task.added` | host | `task`, `title`, `owner`, `after[]` |
| `task.status` | host | `task`, `status`, `note?`, `ref?` (project-relative, forward slashes) |
| `phase.marked` | host | `phase` (`plan`/`signoff`/`build`/`review`/`ci`/`merge`), `note?` |

**Writing**: one complete line per `write` on an append-mode handle (`O_APPEND`; on Windows libuv opens with `FILE_APPEND_DATA`, so each write lands whole at the end). No lock per append. Summary/detail are truncated in the writer, once, for every vendor. Readers skip unparsable lines (a torn last line). Host commands that must validate against the log (`task add/set`, `dispatch --task`) do their read-check-append under the existing `withRunLock`. Activity write errors write one diagnostic to the agent log and stop activity for that agent, never the agent; lifecycle and host write errors fail the command.

**Keeping the log out of Git**: the writer creates `.fenrir/runs/<id>/.gitignore` containing `events.jsonl` when it creates the log. It travels with any copy of the run directory and works in both track modes without touching `info/exclude`. The skill's step 6 copy also leaves `events.jsonl` out.

**Task reducer** `reduceTasks(events) → Task[]` (`cli/src/events/tasks.ts`): `{id, title, owner, after, status, note, ref, attempts[{agent, attempt, status}]}`. `task.added` → `planned`, or `ready` when every `after` task is `done` (re-evaluated while a task is `planned`/`ready`). `agent.dispatched` with that task → `running`. `agent.exited` (success or failure) → `checking`: only the host moves it on (`done`, `rework`, `failed`). `task.status` → that status; the last event wins.

**Agent record**: optional `attempt` (positive integer; resume = previous + 1; older records count as 1) and `task` (nullable). The `watch` event JSON is unchanged.

**Commands**

- `fenrir task add [--run <id>] <task> --title <text> --owner <who> [--after <task>]...` — `<task>` validated like run ids; duplicate, self-dependency, unknown `--after` → exit 1; owner is `host`, `user` or a role in `.agents/fenrir.yaml`.
- `fenrir task set [--run <id>] <task> <status> [--note <text>] [--ref <path>]` — status from the ADR table; `failed`/`dropped` need `--note`; unknown task → exit 1 naming `fenrir task add`; `--ref` must be inside the project and is stored project-relative.
- `fenrir mark [--run <id>] <phase> [--note <text>]`.
- `fenrir dispatch … --task <id>` — task must exist; on `--resume` the task defaults to the previous attempt's, a different one is exit 1.
- `--run` defaults to `.fenrir/current-run` as in `status`; `task`/`mark` on a new run create the run directory and log, not `run.json`. `status` shows a run that has events but no agents yet; with tasks it adds a task table (text) and `tasks` (JSON); otherwise output is unchanged.

**Adapter**

```ts
export type ActivityKind = "command" | "file_change" | "tool" | "message";
export interface Activity { kind: ActivityKind; summary: string; detail?: string; item?: string; state?: "started" | "completed" | "failed" }
export interface ActivityParser { parse(line: string): Activity[] }   // one complete stdout line; unknown → []
interface Adapter { /* existing */ createActivityParser(): ActivityParser }
```

A factory instead of the ADR's bare `parseActivity(line)` because agy's message text spans several lines and must be buffered per step; codex and claude parsers are stateless. Reasoning/thinking never produces activity.

- codex: `command_execution` started/completed → `command` (completion carries exit code and `failed` state on non-zero); `file_change` (completed) → `file_change`; `mcp_tool_call`, `web_search` → `tool`; `agent_message` → `message`; `error` items → `message` with `state:"failed"`; `reasoning` → nothing.
- claude: `tool_use` `Bash`/`PowerShell` → `command`; `Edit`/`Write`/`MultiEdit`/`NotebookEdit` → `file_change`; other tools → `tool` (`started`, `item` = tool_use id); `tool_result` → `completed`/`failed` for that item; `text` → `message`; `thinking`/`redacted_thinking` → nothing.
- agy: tool steps: `run_command` → `command`; `write_to_file`, `replace_file_content`, `multi_replace_file_content`, `sed_file`, `notebook_edit` → `file_change`; others → `tool`; ACTIVE → `started`, DONE → `completed`, other states → `failed`; `item` = step index. `agent_response` deltas → one `message` on DONE (none if empty). `init`, `user_input`, `result` → nothing.

**agy stream-json**: build passes `--output-format stream-json`; session id from `init`, `step_update` or `result.result` (empty ignored); result from the last `result` event's `result` object, still accepting the old top-level json record; `denied_actions` read from the result object (unrecorded: guard test only).

### Split of work

| Part | Owner |
| --- | --- |
| `adapters/types.ts` (interface above), fixtures recorded and sanitized (agy success with a tool call, agy startup failure, codex activity, claude activity), committed before the card | host |
| **Card 1**: activity parsers for all three adapters, agy stream-json build/session/result, `adapters.test.ts` against the fixtures, fixture README | worker (codex) |
| `cli/src/events/*`, `commands/{task,mark}.ts`, `cli.ts`, `dispatch.ts`, `run/worker.ts`, `run/store.ts`, `watch.ts`, `status.ts`, `fake-agent.cjs` (agy stream-json; one command, file change and message line per kind), tests (`events`, `task`, `dispatch`, `cli`, `skills` with two-level subcommands), version pins + `doctor.test.ts` / `fake-doctor.cjs` after live smoke, `docs/cli.md`, `skills/fenrir/SKILL.md` | host |

The events/commands/monitor part stays with the host: it changes dispatch, the monitor and watch together, where the last run found two races.

### Skill changes (`skills/fenrir/SKILL.md`)

- §2: `events.jsonl` is CLI-written and never tracked.
- §3: `fenrir mark plan` when starting; partner plan as a task (`dispatch --task`).
- §3.2: at sign-off, `fenrir task add` every task from the split of work (cards, receipts, review cycles, CI, PR) with `--after`; `task set … waiting-user` while waiting for the user; `mark signoff`.
- §4–6: `mark build/review/ci/merge` on entry; every dispatch passes `--task`; after checking an agent's output `task set` to `done` or `rework`; new tasks for corrections and review cycles when they appear; step 6 copy leaves `events.jsonl` out.

### Acceptance criteria

1. A fake-agent dispatch with `--task` writes `agent.dispatched`, `agent.started`, `agent.session`, ≥ 1 `agent.activity`, `agent.exited` in order; `watch` adds `agent.reported`; stale recovery writes `agent.exited` with `recovered:true`; a resume is attempt 2 on the same task.
2. Each recorded fixture yields the expected activity list; thinking/reasoning, unknown and malformed lines yield `[]`; agy deltas become one message.
3. agy session/result parsing passes on the new stream fixtures and on the old json fixtures.
4. `task add/set`, `mark`, `dispatch --task` reject every invalid input listed above with exit 1; the reducer gives `planned → ready → running → checking → done`.
5. 20 concurrent processes appending to one log produce only complete, valid lines (Ubuntu and Windows CI).
6. Runs without `events.jsonl` (e.g. `dispatch-flaky`) work with `status` and `watch`; `status` output is unchanged for runs without tasks; `watch` JSON is unchanged.
7. With `runs.track: true`, `git ls-files --others --exclude-standard` does not list `events.jsonl`; `info/exclude` is unchanged.
8. Live: one real agy dispatch through the new build shows activity events while it runs and parses its result; codex and claude live smoke (`FENRIR_LIVE_SMOKE=1`) run before their pins change. This run's review dispatches use the new build.
9. `pnpm lint`, `pnpm type-check`, `pnpm test`, `pnpm build`, `git diff --check` pass locally; CI green on Ubuntu and Windows.

### Verification

Scoped during work: `pnpm --dir cli exec vitest run test/events.test.ts test/task.test.ts test/adapters.test.ts test/dispatch.test.ts`. Before review: full `pnpm lint && pnpm type-check && pnpm test && pnpm build` and `git diff --check` by the host (the worker's sandbox cannot run pnpm). Live smoke from the feature worktree build.

## Adoption record

**Both plans agree**: one `events.jsonl` per run with an `{at, run, source, type}` envelope; zod schemas; lifecycle written by dispatch/monitor/watch, with `watch` JSON unchanged; parser returns an array per line; reasoning never emitted; `task`/`mark` usable before the first dispatch without creating `run.json`; strict `--after` (targets must exist); `--resume` inherits the task; failed agents and stale recovery write `agent.exited`; activity write errors never kill the agent; record fixtures before coding; `fake-agent.cjs` switches agy to stream-json; `skills.test.ts` must understand two-level subcommands; parsers go to the worker.

**Adopted from the partner**

- Keep `events.jsonl` out of Git with a per-run `.gitignore` written by fenrir, instead of the host's plan to add a rule to `info/exclude`: an existing test and `docs/cli.md` fix that `runs.track: true` leaves `info/exclude` alone, and the per-run file also travels with copies. The partner's extra root `.gitignore` entry is dropped: one mechanism is enough.
- `attempt` as an incrementing number (resume = +1) instead of the host's uuid: readable on the board ("attempt 2").
- `--ref` stored project-relative, so host records hold no absolute paths.
- Update tested version pins for every vendor whose live smoke passes, with `doctor.test.ts` / `fake-doctor.cjs` as siblings; add `task`/`mark` to `cli.test.ts` help checks.
- `validateId` takes a label so task-id errors say "task".

**Partner points rejected**

- A per-run `events.lock` around every append: a monitor killed while holding it would block every later event (including host commands) for that run until someone removes the lock by hand. Single-line `O_APPEND` writes need no lock; criterion 5 tests it on both platforms.
- Codex commands only on `item.started`: the board would never see a command's exit code or failure (the last run's worker had a failing command tool). Start and completion are both emitted, linked by `item` and `state`.
- A failed agent moves its task to `failed`: the ADR defines `failed` as "given up, with a reason", a host decision. A failed exit goes to `checking` like a successful one.
- A second worker card for the event log, commands and monitor: this changes dispatch, the monitor and watch together, where the last run found two races; the host keeps it.
- Stateless `parseActivity(line)`: agy message text spans lines (recorded), so the parser is a per-agent factory.
- Truncation helpers in each adapter: truncation happens once in the event writer.
- Claude `Bash` only for commands: on Windows claude runs commands through `PowerShell` (recorded).
- Partner `(guess)` items settled by recordings: agy's format, codex/claude activity fields.

**Host points dropped**: `info/exclude` rule (above); uuid attempts (above); `agent.started` carrying spawn errors (a failed start writes `agent.exited`, as the partner proposed).

## Open decisions

1. **Use the in-development build for this run's own reviews.** Recommendation: yes. The review dispatches then double as the live smoke and this run appears in its own event log. If the new build misbehaves, the host falls back to the installed `fenrir` for that dispatch and records a finding.
2. **Merge order.** The feature PR implements ADR 0002, which is still in PR #22. Recommendation: merge #22 first; the feature PR is opened after that and rebased if needed.

## Sign-off

- By: the user, 2026-12-03, in the host session.
- Plan accepted as written.
- Open decision 1: the in-development build is used for this run's review dispatches (host falls back to the installed `fenrir` if it misbehaves).
- Open decision 2: PR #22 (ADR 0002) merges before the feature PR opens; the merge itself is confirmed with the user separately.
