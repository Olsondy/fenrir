# ADR 0002: Observable workflow board

- Status: accepted; event log tracking amended by [ADR 0003](0003-project-owns-run-directory-tracking.md); full mode dropped by [ADR 0004](0004-lite-and-board-no-full-mode.md); frontend build step amended by [ADR 0005](0005-board-ui-preact-build.md); read-only page amended by [ADR 0007](0007-board-role-model-config.md) (a role's model may be set); event fields and serving `messages/` amended by [ADR 0008](0008-handover-messages.md)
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

An agent exiting successfully moves its task to `checking`, not `done`: only the host's acceptance makes it `done`. For tickets, status comes from the issue, first match: closed is `done` (`dropped` when closed as not planned or duplicate); `ready-for-human` / `needs-info` give `waiting-user`, ahead of stage labels so a ticket stuck on a person is never hidden; an `sop:*` stage label maps to the table above; open blockers give `planned`; an open linked pull request gives `running`; anything else is `ready`, with or without `ready-for-agent`. Plain issues are the common case: none of the labels or markers are required.

Lite tasks are registered at sign-off from the plan's split of work, so open work is visible before it starts. New tasks found later (a correction, a review cycle) are added when they appear. CI and merge are registered when a review passes, after the passing review: a task's dependencies cannot change once registered, and registering them at sign-off left them attached to the first review cycle when more cycles followed.

### 2. One event log per run

Each run gets `.fenrir/runs/<id>/events.jsonl`, append-only, one JSON object per line with `at`, `run`, `source` and `type`. Task state, agent state and the workflow are all computed from it. Three sources write it:

- **CLI lifecycle** (written by `dispatch`, the monitor and `watch`): `agent.dispatched`, `agent.started`, `agent.session`, `agent.exited`, `agent.reported`. `fenrir dispatch --task <id>` links the attempt to its task; a resume is a new attempt on the same task.
- **Agent activity** (written by the monitor while the agent runs): every vendor stream line is normalized by a new adapter method `parseActivity(line)` into `agent.activity` events with `kind` one of `command`, `file_change`, `tool`, `message`, a one-line `summary` and an optional `detail`. Lines the adapter does not recognize stay only in the raw log.
- **Host records**, through new commands:
  - `fenrir task add --run <id> <task> --title <text> --owner <who> [--after <task>...]`;
  - `fenrir task set --run <id> <task> <status> [--note <text>] [--ref <path>] [--verdict passed|needs_changes] [--by <task>]`: `--verdict` (with `done`) records a review's outcome, `--by` (with `rework`) the task whose check sent the work back, so the board can draw send-backs from data rather than from note text;
  - `fenrir mark --run <id> <phase> [--note <text>]` for workflow phases: `plan`, `signoff`, `build`, `review`, `ci`, `merge`;
  - `fenrir task batch --run <id> [--file <file>]`: any number of the three above in one call, one per line in the same syntax, recorded together or not at all.

  The `fenrir` skill tells the host when to call each one.

Events stay local: they contain paths, commands and message text. They are never part of a tracked run record (see #21).

### 3. agy streams

The agy adapter switches to `--output-format stream-json`, so its activity appears while it works. Session id, result and failure parsing move to the stream format, with new recorded fixtures and a live smoke run before the tested range changes.

### 4. `fenrir board`

`fenrir board` is a subcommand of the `fenrir` CLI, not a separate tool. It starts a local, read-only web board:

- Bound to `127.0.0.1` only; prints its URL. Pushes updates to the page over Server-Sent Events.
- One self-contained HTML page shipped in the package: no CDN, no frontend build step, no new runtime dependencies (`node:http`).
- Reads local run events (checked about every second) and, when the repository is on GitHub, the tracker through `gh` GraphQL: only while a page is connected, every 30 s, each spec's tree refetched only when it changed, comment markers fetched only for tickets whose `updatedAt` changed. Ticket lanes come from `role:*` labels, else from assignees when two or more people are assigned, else from the parent issue.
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
