# Requirement

Implement delivery item 1 of ADR 0002 ("Observable workflow board"), quoted in full at the end of this prompt:

> Event log; `fenrir task`, `fenrir mark`, `dispatch --task`; `parseActivity` for all three adapters; agy stream-json; the skill's instructions for recording tasks and phases.

In the user's words: the user cannot see what codex/agy are doing during a lite run ("a black box, I only hear the host's summaries"), and every instruction sent to an agent, every host step and every decision the user must make is a task that should have a done/not-done status. The board itself (`fenrir board`, delivery items 2-4) is NOT part of this requirement; this requirement produces the data the board will read.

User decisions already taken: the board is read-only in its first version; agent lanes show actions and messages, not reasoning text; the board is a subcommand of the `fenrir` CLI.

## Read first

- `AGENTS.md` (project rules, verification commands, Windows + Ubuntu CI requirements)
- `docs/cli.md` (current dispatch / status / watch / doctor behavior and run state layout)
- `docs/decisions/0001-headless-multi-vendor-lite-mode.md`
- `docs/notes/0001-lite-acceptance-run.md` (what the first lite run found)
- `cli/src/cli.ts`, `cli/src/commands/*.ts`
- `cli/src/run/store.ts`, `cli/src/run/worker.ts`, `cli/src/run/paths.ts`, `cli/src/run/command.ts`
- `cli/src/adapters/*.ts` and `cli/test/adapters.test.ts`, `cli/test/fixtures/adapters/*`
- `cli/test/dispatch.test.ts`, `cli/test/fixtures/fake-agent.cjs`, `cli/test/helpers/timing.ts`
- `skills/fenrir/SKILL.md`, `cli/test/skills.test.ts`

Do not run any commands: in this headless mode shell commands are denied and the turn ends with an empty response. Read files only. Mark anything you would have measured or could not verify as `(guess)` and say what would settle it.

## Facts from the environment (checked by the host)

- Installed versions: agy 1.5.23, codex 0.173.0, claude 2.1.327. Adapters' tested ranges are older (`doctor` warns about version drift).
- `agy --help` lists `--output-format stream-json`. Its exact line format has not been recorded yet; plan how it gets recorded and validated (fixtures + live smoke run) rather than assuming a format.
- Prompts are passed as argv; Windows limits a command line to 32,767 characters.
- Related open issues: #17 (dispatch holds the state lock across `git worktree add`), #20 (long inputs to agents), #21 (`runs.track: true` would commit files containing absolute local paths; the ADR says `events.jsonl` is never tracked).

## Constraints

- Paths and process launches must work on Windows and Ubuntu; compare paths with `cli/src/run/paths.ts`, spawn through `cli/src/run/command.ts`.
- No new runtime dependencies unless clearly justified.
- Existing `run.json`, `status` and `watch` behavior and output must stay compatible; existing runs without `events.jsonl` must keep working.
- Concurrent writers: several detached monitors and host commands may append to the same run's event log at once.
- Waits in tests derive from `cli/test/helpers/timing.ts`; literal timeouts are rejected by `cli/test/timing.test.ts`.
- Skill and role files state rules only (do / don't), no incident history.
- Say how the work splits into a self-contained, fixed-interface part that could be handed to another agent and the parts that need back-and-forth.

## Output

Follow your role instructions: your final message is the plan in the format given there.

---

# ADR 0002 (accepted; not yet on the main branch, so quoted here)

# ADR 0002: Observable workflow board

- Status: accepted
- Date: 2026-12-03

## Context

fenrir runs agents headless. That removed the transport failures of the first version, but it also removed the only window the user had into the work. In the lite acceptance run (#9, `docs/notes/0001-lite-acceptance-run.md`) the user saw only the host's summaries. What the planner, worker and reviewers were doing was visible to nobody while it happened; the host read their logs afterwards. Nor could the user see which pieces of work were done and which were still open: lite has no tickets, so the only task list was in the host's head and a hand-written `timeline.md`.

What the run left behind:

- **Codex** streams structured events. The worker's log holds 21 `item.started` and 27 `item.completed` events: commands, file changes, MCP tool calls and messages. The information exists; nothing presents it.
- **Claude** (`-p --output-format stream-json`) streams assistant messages with tool calls in the same way.
- **agy** runs with `--output-format json`, which prints one record when the turn ends. The reviewer's whole log was 4,982 bytes: nothing is visible while agy works. `agy --help` lists `--output-format stream-json`.
- **Host steps** (plans, sign-off, task cards, receipts, review cycles, CI) have no record in fenrir.

The ticket workflow has the same gap at a larger scale. With `to-spec` / `to-tickets` and the first version (`dev-sop`), a spec is a GitHub issue, its tickets are sub-issues with native `blocked_by` edges, stages are `sop:*` labels, and agent steps are `<!-- sop:... -->` comment markers. There is no overview: the user searches issues one by one and forgets work over time. One GitHub GraphQL query returns a spec with its sub-issues, labels and blocking edges (checked against #2).

Two questions need answers at a glance, in every mode:

- **Workflow**: where is the work now, who is acting, and is anyone waiting for the user?
- **Tasks**: which pieces of work exist, which are done, and which are still open or blocked?

## Decision

### 1. Tasks: one model for every mode

A **task** is one piece of work with an owner and a done/not-done outcome. Every mode produces tasks:

- **Tickets** (full mode, `to-spec` / `to-tickets`, `dev-sop`): each GitHub sub-issue is a task; its dependencies are the native `blocked_by` edges; its parent spec groups it.
- **Lite runs**: every instruction to another agent is a task (the partner plan, each task card, each review cycle), and so are the host's own steps (merge the plans, verify a receipt, commit, open the PR) and the user's (sign off, decide an open question). The run groups them.

Fields: `id`, `title`, `owner` (`host`, `user`, or a configured role), `after` (task ids it depends on), `status`, and for agent tasks the agent attempts that worked on it.

Status, the same in every mode:

| Status | Meaning |
| --- | --- |
| `planned` | Known, not started; some dependency is not done |
| `ready` | Every dependency is done; can start |
| `running` | An agent or the host is working on it |
| `checking` | The agent finished; the host is checking its output |
| `rework` | The check or a review sent it back |
| `waiting-user` | Needs a user decision or sign-off |
| `done` | Accepted |
| `failed` / `dropped` | Given up, with a reason |

An agent exiting successfully moves its task to `checking`, not `done`: only the host's acceptance makes it `done`. For tickets, status comes from the issue: closed is `done`, an `sop:*` stage label maps to the table above, otherwise open blockers give `planned`, `ready-for-agent` gives `ready`, and `ready-for-human` / `needs-info` give `waiting-user`.

Lite tasks are registered at sign-off from the plan's split of work, so open work is visible before it starts. New tasks found later (a correction, a review cycle) are added when they appear.

### 2. One event log per run

Each run gets `.fenrir/runs/<id>/events.jsonl`, append-only, one JSON object per line with `at`, `run`, `source` and `type`. Task state, agent state and the workflow are all computed from it. Three sources write it:

- **CLI lifecycle** (written by `dispatch`, the monitor and `watch`): `agent.dispatched`, `agent.started`, `agent.session`, `agent.exited`, `agent.reported`. `fenrir dispatch --task <id>` links the attempt to its task; a resume is a new attempt on the same task.
- **Agent activity** (written by the monitor while the agent runs): every vendor stream line is normalized by a new adapter method `parseActivity(line)` into `agent.activity` events with `kind` one of `command`, `file_change`, `tool`, `message`, a one-line `summary` and an optional `detail`. Lines the adapter does not recognize stay only in the raw log.
- **Host records**, through new commands:
  - `fenrir task add --run <id> <task> --title <text> --owner <who> [--after <task>...]`;
  - `fenrir task set --run <id> <task> <status> [--note <text>] [--ref <path>]`;
  - `fenrir mark --run <id> <phase> [--note <text>]` for workflow phases: `plan`, `signoff`, `build`, `review`, `ci`, `merge`.

  The `fenrir` skill tells the host when to call each one.

Events stay local: they contain paths, commands and message text. They are never part of a tracked run record (see #21).

### 3. agy streams

The agy adapter switches to `--output-format stream-json`, so its activity appears while it works. Session id, result and failure parsing move to the stream format, with new recorded fixtures and a live smoke run before the tested range changes.

### 4. `fenrir board`

`fenrir board` is a subcommand of the `fenrir` CLI, not a separate tool. It starts a local, read-only web board:

- Bound to `127.0.0.1` only; prints its URL. Pushes updates to the page over Server-Sent Events.
- One self-contained HTML page shipped in the package: no CDN, no frontend build step, no new runtime dependencies (`node:http`).
- Reads local run events (checked about every second) and, when the repository is on GitHub, the tracker through `gh` GraphQL (default every 30 s; comment markers fetched only for tickets whose `updatedAt` changed).
- Works in any Git repository: the tracker side needs `gh`, not `.agents/fenrir.yaml`.
- `fenrir board --out <file>` writes a static snapshot of the same page with its data embedded.
- No actions in this version: it never dispatches, approves, cancels or writes to GitHub.

Workflow and tasks are two views of the same tasks, shown together for each run or spec:

- **Workflow**: the tasks as a graph along their dependencies, coloured by status, with the current phase and anything `waiting-user` highlighted.
- **Task list**: the same tasks as a tracking table (owner, status, dependencies, current agent, attempts or review cycle, last activity), with open work first.
- **Agent lanes**: one lane per agent attempt with role, vendor, status, elapsed time and its live activity feed. Selecting a task shows its lanes and its files (plan, card, receipt, review).
- **Overview**: every run and every spec with progress (done / total tasks), so nothing is forgotten.

### 5. Delivery

Four lite requirements, each run through fenrir lite and shown on the board as soon as it exists:

1. Event log; `fenrir task`, `fenrir mark`, `dispatch --task`; `parseActivity` for all three adapters; agy stream-json; the skill's instructions for recording tasks and phases.
2. `fenrir board` for runs: workflow graph, task list and live agent lanes.
3. Tickets as tasks: specs, sub-issues, blocking edges and `sop:` markers from GitHub.
4. Static export.

## Consequences

- The user sees every task and its state, every agent's activity while it works, and when the host is waiting for them, without asking the host.
- Lite runs and ticket workflows use one task model, so one board serves both and full mode can reuse it.
- Raw agent activity (commands, paths, message text) is shown locally. The board binds to the loopback interface and the event log is never tracked.
- The adapter interface grows by `parseActivity`. Vendor stream formats change between versions, so each adapter keeps recorded fixtures and a live smoke test, as for result parsing.
- Lite task status beyond agent lifecycle depends on the host calling `fenrir task` and `fenrir mark`. Agent lanes do not: they come from CLI events. A missing host record shows as a task stuck in `checking` or a gap in the phases, not as wrong data.
- Tracker polling costs about 120 GraphQL requests per hour per board at the default interval.

## Alternatives considered

- **Static HTML the host regenerates after each step**: depends on the host remembering, and is never live.
- **Tailing logs in a terminal or Herdr panes**: raw, vendor-specific output; no task list; the first version moved away from panes.
- **GitHub Projects**: covers tickets, but not agent activity or lite runs, which have no tickets.
- **Creating GitHub issues for lite tasks**: gives lite a task list, but turns lite into ticket mode and publishes every small step.
- **Inferring host steps from files in the run directory**: couples the board to file names and cannot express "waiting for the user".
- **A separate tool for the ticket side**, for projects that use `to-spec` / `to-tickets` without fenrir runs: saves those projects installing the fenrir CLI, but splits one task model across two tools. `fenrir board` already works in any repository without fenrir config.

## Settled at review

- The first version is read-only. Actions such as signing off a plan from the board may come later, through their own decision.
- Agent lanes show actions and messages, not reasoning text.
