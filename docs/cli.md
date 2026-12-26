# fenrir CLI

The CLI scaffold requires Node 22+ and pnpm 10.18.0. Run from the repository root:

```sh
pnpm install --frozen-lockfile
pnpm build
node cli/dist/cli.js --help
```

The executable is `cli/dist/cli.js` (`node cli/dist/cli.js --help` also works).
The package is `@olsondy/fenrir` and installs the `fenrir` executable.
`setup`, `dispatch`, `status`, `watch`, `doctor`, `task`, `ticket`, `mark`, `host` and `board` are implemented. Help exits 0; usage and
configuration errors exit 1. Watch returns 2 for a failed agent and 3 for a timeout.

## Setup

```sh
fenrir setup              # skills, then the current project
fenrir setup --dry-run    # show what would change, write nothing
fenrir setup --yes        # apply without asking
fenrir setup --skills-only
fenrir setup --config-only
fenrir setup --host       # also add a managed host section, see Managed host
```

`setup` is the install entry, on Windows, macOS and Linux, without bash. Each
line it prints has `ok`, `plan`, `warn` or `fail`, a name and a message.

**Skills.** The CLI carries the `fenrir` and `dev-sop` skills: the published
package bundles them, and a CLI installed or linked from a clone reads the
clone's `skills/`. `setup` copies each one to `~/.agents/skills/<name>`
(`FENRIR_SKILLS_DIR` overrides the directory). An installed copy that differs
is listed file by file and replaced only after confirmation. Rerun `setup`
after upgrading fenrir.

**Claude Code.** When `~/.claude` exists or `claude` runs, `setup` links
`~/.claude/skills/<name>` to the shared copy: a directory junction on Windows,
which needs no administrator rights, and a symbolic link elsewhere
(`FENRIR_CLAUDE_SKILLS_DIR` overrides the directory). A real directory there,
such as a copy made by `install.sh`, is replaced by a link only after
confirmation; a link to somewhere else is left alone. If a link cannot be
created, `setup` copies the skill and warns that upgrades need another
`setup`.

**Project.** Inside a Git checkout, `setup` works on the main checkout:

- With `.fenrir/config.yaml`, it validates it.
- With only the legacy `.agents/fenrir.yaml`, it shows a migration and applies
  it after confirmation:
  - it writes `.fenrir/config.yaml`;
  - a role file equal to a built-in packet becomes `packet: <name>` and the copy
    is deleted;
  - an edited role file moves to `.fenrir/roles/`;
  - it deletes the legacy file, and `.agents/fenrir/` when that is left empty.

  Other files under `.agents/` are untouched.
- With no configuration, for example in a fresh clone where `.fenrir/` was not
  committed, it detects which of `claude`, `codex` and `agy` run, drafts
  `.fenrir/config.yaml` and writes it after confirmation.
  - **Roles.** The worker is the first of codex, claude and agy that is
    installed. The planner and reviewer prefer a different vendor.
  - **Instructions.** Every role uses a built-in packet.
  - **Launch args.** They are written out explicitly. Codex roles get
    `--sandbox workspace-write` (worker) or `--sandbox read-only`. On Windows
    they also choose Codex's Windows sandbox: `windows.sandbox="elevated"` for
    the worker, so that it can run tests, and `"unelevated"` for read-only
    roles (see [Codex's sandbox on Windows](#codexs-sandbox-on-windows)).
    Claude and agy roles get none. No drafted flag bypasses a sandbox.
  - **Verification.** Commands come from the `lint`, `type-check`, `test` and
    `build` scripts in `package.json`, run with the lockfile's package manager.

Both configuration files at once is an error. Outside a Git checkout the
project step is skipped. `setup` never writes Git ignore rules.

Installing a missing skill or link needs no confirmation. Anything that
replaces or deletes files, or creates the configuration, asks in a terminal
and is applied with `--yes`. Without a terminal and without `--yes`, `setup`
prints the plan, applies none of those items and exits 1. `--dry-run` writes
nothing and exits 0. No installed agent CLI is exit 1.

Run history is not carried between machines. A collaborator continues from
branches, pull requests and issues.

## Doctor

```sh
fenrir doctor
fenrir doctor --json
```

`doctor` checks prerequisites without starting agents, sending inference
requests, logging in or installing anything. It reads configuration and
project-relative paths from the main checkout, including when called from a
linked worktree or a subdirectory.

Each text line has `ok`, `warn` or `fail`, a check name and a message. Warnings
and failures include repair instructions. JSON returns
`{"checks":[{"name":"config","status":"ok","message":"..."}],"ok":true}`.
Exit is 1 if any check fails, otherwise 0; warnings never fail the command.
Configuration errors are included in the report, and independent Git and
GitHub checks still run.

Checks include:

- Git repository discovery; write/search permissions on the current checkout,
  main checkout and `<main checkout>/.worktree`. If `.worktree` does not exist,
  its nearest existing parent must be writable. No directories are created.
- Configuration validity. A valid legacy `.agents/fenrir.yaml` is `warn`, with
  `fenrir setup` as the migration.
- Role instructions:
  - **Built-in packets** must be readable in the installed fenrir.
  - **Project files** must be readable inside the project.
  - **Shadowing files:** a project file named like a built-in packet
    (`.fenrir/roles/worker.md`) whose content differs from that packet is
    `warn`. Keep it if the change is intended.
- `sandbox.<role>`, on Windows, for each codex role that runs in a sandbox.
  It reads the role's `launch_args` and never fails. See
  [Codex's sandbox on Windows](#codexs-sandbox-on-windows). It is `warn` when:
  - `launch_args` do not set `windows.sandbox`, or set an unknown value;
  - the role may write and uses `unelevated`, where many tests cannot run;
  - the role uses `elevated` and Codex has not set that sandbox up for this
    user (no `.sandbox/setup_marker.json` in the role's home, else in
    `CODEX_HOME`, by default `~/.codex`).
- [Homes](#homes-an-account-per-role), when this computer defines any or a role
  names one:
  - `<kind>.home.<name>` for each home of a vendor the project uses: the
    directory exists and the CLI is logged in there. A problem is `fail` when a
    role uses the home, otherwise `warn`.
  - `role.<role>.home` is `fail` when the role names a home that this computer
    does not define.
  - `homes` reports an invalid homes file: `fail` when a role has `home`,
    otherwise `warn`.
- `skills.fenrir` and `skills.dev-sop`: `warn` when the copy in
  `~/.agents/skills` is missing or differs from the skills this fenrir
  carries. Run `fenrir setup`. These checks never fail.
- One binary and version check per distinct kind used by a role. Unused default
  `agents` entries are not probed. Executable overrides work as in dispatch.
  The command calls the adapter's `version()` and compares it with that
  adapter's exact `testedVersionRange` pins. A mismatch reports `warn` with
  `version drift`, even when all configured CLIs have updated.
- Authentication status using the configured Claude executable's
  `auth status` or Codex executable's `login status`. These status probes do
  not submit prompts. A failed status probe is a failure with login/repair
  instructions. Antigravity reports `warn` with `not checked` because there
  is no supported non-billing auth probe. An unavailable binary also leaves
  its auth and version checks `not checked`. This is the vendor's default
  account; the check is left out when every role of the vendor has a `home` and
  the managed host does not use the vendor.
- `github.repo`: the project's GitHub repository from its git remotes
  (`origin` first, else the only GitHub remote); `warn` when there is none.
- `gh auth status`, which must succeed when the project has a GitHub remote:
  fenrir pushes and opens pull requests through `gh`, and the board reads
  specs through it. Without a GitHub remote it reports `warn` with
  `not checked`. Authentication probe stdout/stderr is discarded; reports
  contain only a bounded failure reason and repair steps.
- With a GitHub remote and a `host` section: `warn` when `host.launch_args` do not
  allow `fenrir ticket create`. A managed host needs it to split a run into
  [sub-tickets](#sub-tickets); add `Bash(fenrir ticket:*)` to its allowed tools.
- Every declared optional skill's project-relative `source`: either a readable
  file or a directory containing readable `SKILL.md`. Missing, unreadable or
  invalid sources report `warn` with `using built-in fallback` and the
  configured fallback instructions.

Status probes run without a shell, with stdin closed, a 10-second timeout and
a 1 MiB output limit. Adapter version probes also have a 10-second timeout.
Apart from `sandbox.<role>` and the managed host's permission for `fenrir ticket`,
doctor does not validate launch arguments. It does
not prove that a future inference request will succeed; authentication results reflect the status probe only.

## Dispatch and status

```sh
fenrir dispatch --role worker --branch feat/example --prompt-file task.txt --run example
fenrir status --run example
fenrir status --run example --json
fenrir dispatch --role worker --branch feat/example --prompt-file rework.txt --run example --resume <agent>
fenrir dispatch --role worker --branch feat/example --prompt-file card.md --run example --task card-1
```

`dispatch` prints one generated agent name and exits after a detached monitor
has launched the configured command. The monitor survives the dispatch caller,
streams stdout and stderr to the agent log, records the session id when it
becomes available, and persists completion after the command closes. The
prompt is written to the command's stdin, which is then closed; commands run
without a shell. Role instructions are read from the
main checkout and prepended to the task prompt; `--prompt-file` is relative to
the caller's directory. Relative executable paths resolve from the main checkout.
Only the role's configured `launch_args`, `model` and `effort` are passed to the adapter.

Git identifies the main checkout even when invoked from a linked worktree.
Dispatch creates or reuses `<main checkout>/.worktree/<branch>` without
switching the main checkout's branch. A reused worktree must have the requested
branch checked out. Two running agents cannot share a worktree, including across
runs. Dependencies in new worktrees remain the host's responsibility.

`--from <ref>` says where a new branch starts. Without it, a new branch starts from
the managed host's branch, or from the main checkout's `HEAD` in a run without
one. A branch or worktree that exists is used as it is. A `<ref>` that is no
commit or starts with `-` is exit 1 before any state is written, and so is
`--from` with `--resume`.

`--run <id>` is required on `dispatch`, `watch`, `task` and `mark`: a default
could put one run's records into another. Dispatch creates the run when it does
not exist and points `.fenrir/runs/.current-run` at it. Only `status` falls back
to that pointer (or the older `.fenrir/current-run`); a missing
run is an error when explicitly selected. With no current run, status exits 0
and prints a message (JSON: `{"run":null,"agents":[]}`). Run and agent ids use
1–128 letters, digits, underscores or hyphens, starting with a letter or digit.

`--resume <agent>` requires a finished agent with a session id in the selected
run and the same role, kind and worktree branch. It calls the adapter's resume
builder, keeps the agent name and session id, appends to the existing log, and
replaces that agent's status and timestamps with the new attempt. Each attempt
gets a separate final message file. A changed role kind affects new agents;
it cannot resume a different vendor's session.

A resume stays in the [home](#homes-an-account-per-role) the agent was started
in. When it cannot succeed, dispatch starts a **new session with the context**
instead, and says so on stderr:

- **When:** the recorded home's directory is gone, or the role's Codex
  `model_provider` in `launch_args` differs from the one the agent was started
  with. Agents recorded by an older fenrir have no provider id and resume as
  before.
- **On request:** `--resume <agent> --new-session`, also for an agent without a
  session id. Use it to move open work to another account.
- **What the agent gets:** the role instructions, the agent's earlier prompts and
  replies in order, then the new prompt. Diffs attached to earlier prompts are
  left out.
- **What stays:** the agent's name, task and worktree. It is the agent's next
  attempt, in the home the role names now.

`--task <id>` links the attempt to a task registered with `fenrir task add` in
the same run; an unknown task is exit 1. A resume stays on the previous
attempt's task: omitting `--task` keeps it, naming a different one is exit 1.

Dispatch requires the user's decision on the second send-back in a `lite`
run, or the fourth send-back of a `full` or unlevelled card. It exits 1
and writes nothing until that answer is recorded. This holds for a new agent,
`--resume`, `--new-session` and `--after`.

- **What counts:** a `rework` recorded after an attempt of the task succeeded,
  whoever recorded it. Failed attempts and a second `rework` before the next
  successful attempt do not count. `rework` itself can always be recorded.
- **What lifts it:** the answer to a question in a task added with
  `--owner user --after <task>`, newer than the latest send-back that counts. In
  a [managed run](#managed-host) that is an answer passed on with
  `fenrir host answer`; otherwise the question's task set to `done`.
- **For how long:** until the task is sent back again. Then a new answer is
  needed.

The limit is fixed; there is no configuration key.

The prompt (role instructions, then the prompt file) reaches the agent on its
stdin, which is then closed; nothing about it goes on the command line, so its
size is not limited by the platform.

`--attach-diff <base>` is for reviewers that cannot run git. Dispatch runs, in
the worktree:

- `git status --short`;
- `git log --stat <base>..HEAD`;
- `git diff <base>...HEAD`.

It appends their output to the prompt as a "Review inputs" section, each in a
code fence longer than any backtick run in it. `<base>` must name a commit and
may not start with `-`; otherwise dispatch exits 1 before any state is written.
Output over 16 MiB is an error. Nothing is written to the worktree or to ignore
rules.

Read-only git for headless reviewers, per vendor:

- **codex:** `--sandbox read-only` in the role's `launch_args` lets it run git.
- **agy:** headless mode denies shell commands, and no setting tried has granted
  them, so use `--attach-diff`. It also denies reading files outside the worktree,
  such as those under `.fenrir/runs/`: put what the agent needs from there into the
  prompt as text. A denied call ends the attempt without a result, so dispatch adds
  both limits to every prompt for agy, also on resume.
- **claude:** grant tools in its `launch_args` as its documentation describes,
  or use `--attach-diff`.

Run state is always stored under the main checkout:

```text
.fenrir/
  config.yaml          # configuration, see Configuration
  roles/               # optional project role packets
  runs/
    .current-run
    .dispatch.lock       # while a worktree is prepared
    .state.lock          # while state is read or written
    <run-id>/
      run.json
      events.jsonl
      logs/<agent>.log
      messages/<agent>-<id>.txt            # an attempt's final message
      messages/<agent>-<attempt>.sent.txt  # what the attempt was sent
```

Names starting with `.` are never run ids, so the pointer and the locks are not
listed as runs. Whether `.fenrir/` is committed is the project's choice; fenrir
writes no ignore rules. A project that shares its configuration but not its runs
ignores `.fenrir/runs/`; ignoring all of `.fenrir/` keeps the configuration local
too.

`run.json` contains `{ "id": "<run-id>", "agents": [...] }`. Each agent has
`name`, `role`, `kind`, `session_id`, `pid`, `worktree`, `log`, `status`,
`exit_code`, `started_at`, `ended_at` and `final_message_file`. Paths are absolute;
timestamps are UTC ISO strings. `session_id`, `pid`, `exit_code` and `ended_at`
start as `null`. `pid` is the vendor process pid. Status is `running`,
`succeeded` or `failed`; success requires the adapter's terminal success record
as well as exit 0. Signal termination has a null exit code; spawn failures
retain Node's diagnostic and exit code when available. The final message file
contains the parsed final response or diagnostic for every vendor.

Agents also record `monitor_pid` (the detached monitor's pid) and `reported_at`
(the UTC ISO time when watch consumed completion, initially `null`). Older
records without these fields remain readable. Resume resets both fields for
the new attempt. `attempt` counts attempts (1, then +1 per resume; records
without it count as 1), `task` is the `--task` id or `null`, and `model` is
the role's configured model or `null` for the vendor default (absent in older
records). `effort` is the reasoning effort set in the configuration, also when
it is set in `launch_args`, or `null` when fenrir knows none (absent in older
records). `home` and `home_path` are the name and directory of the home the agent
runs in, when it has one, and `provider` is the Codex `model_provider` set in
`launch_args`, or `null`. `home_path` and `provider` appear in no output.

State writers serialize through `.fenrir/runs/.state.lock` and replace JSON files
atomically. `cli/src/run/store.ts` provides `projectPaths`, `currentRun`,
`readRun`, `withRunLock`, `writeRun` and `updateAgent` for command handlers.
Call `writeRun` while holding the lock; `updateAgent` acquires it internally.
The state lock is held only for short reads and writes, never while git runs.
A writer waits up to 10 seconds for a running owner.

`dispatch` and `host start` prepare worktrees one at a time under a second lock,
`.fenrir/runs/.dispatch.lock` (`withDispatchLock`). They check the state, release
the state lock while git works, then check the state again before they record the
agent or host. If the state no longer allows it, the command fails without a
record; a worktree it has created stays and is reused by the next attempt. The
order is dispatch lock, then state lock; never take the dispatch lock while
holding the state lock.

Another dispatch waits up to 5 minutes for a running owner of the dispatch lock.

Both locks are files that hold their owner's process id from the moment they
exist. If the owner was killed, the next command that needs the lock clears it and
goes on; a small `.recovery-*` file next to the lock stays behind. A lock cannot be
cleared this way when another process has got the owner's id since, or when an
older fenrir version left it without an owner. Then the command fails and names the
path: make sure that no fenrir command is using it, remove it and retry.

`.fenrir/` is fenrir's working state, like an editor's or agent's own
directory in a project. fenrir writes no Git ignore rules: whether `.fenrir/` is
committed is the project's choice (for example `/.fenrir/` in `.gitignore`). It
holds absolute local paths, agent output, commands and message text, so check
that before committing it. fenrir always reads the main checkout's `.fenrir/`;
copies committed on branches or present in linked worktrees are never read.
Committing it does not change how runs work, but files such as `run.json` and
`events.jsonl` keep changing while runs are active. Deleting `.fenrir/` deletes
the run state: `status` and `watch` no longer know earlier runs, and agents
running at that moment cannot record their completion.

Text status lists each agent's role, kind, model (`vendor default` when none is
known; followed by the effort in brackets when fenrir knows it), status, elapsed time, tokens, exit code and log path, then a `Usage:`
line with the run's total when any agent reported usage. When an agent has a
[home](#homes-an-account-per-role), a `HOME` column gives its name, and JSON has
`home` on that agent. JSON status returns
`{ "run": "<run-id>", "agents": [...] }`, with the persisted agent fields plus
`elapsed` in seconds, `model` (the stream-reported model, else the configured
one, else `null`), `effort` (or `null`) and `usage` (the attempt's latest usage or `null`), and a
top-level `usage` when the run has any. Completed agents use
their end time, so elapsed does not keep increasing. Status does not require
configuration or vendor executables. When the run has tasks, text status adds a
task table and JSON adds `tasks` (see [Events, tasks and phases](#events-tasks-and-phases));
a run with host records but no agents yet shows an empty agent list.

## Watch

```sh
fenrir watch --run example
fenrir watch --run example --timeout 60
```

`watch` works from the main checkout or a linked worktree. It refuses a run with
a [managed host](#managed-host), whose supervisor watches it. It returns the first unreported completion immediately, or polls every
250 ms until an agent finishes. The dispatch caller may have exited before watch
starts; completion and event consumption come from persisted state. Watch does
not load configuration or invoke vendor CLIs.

Each completion prints exactly one JSON object on stdout:

```json
{"run":"example","agent":"agent-example","role":"worker","kind":"codex","exit_code":0,"status":"succeeded","session_id":"session-example","final_message_file":"/project/.fenrir/runs/example/messages/agent-example-attempt.txt","log":"/project/.fenrir/runs/example/logs/agent-example.log"}
```

Successful agents return exit 0; failed agents return exit 2, preserving their
actual exit code (or `null` for signal termination) in the event. Watch records
`reported_at` under the state lock before printing, so concurrent watchers cannot
consume the same completion. Resume makes the next attempt reportable again.
If watch is interrupted after recording consumption but before printing, that
event is consumed; use `status --json` to inspect the persisted completion.

With no running agents and no unreported completions, watch
prints a clear message and exits 0 immediately. A missing
run or invalid state returns exit 1. `--timeout` accepts finite, non-negative
seconds, including fractions; `0` checks once without waiting. Timeout prints a
message to stderr and exits 3 without consuming a completion or stopping agents.
The same timeout bounds state-lock contention; an expired wait cannot consume a
completion written after the deadline. With `--timeout 0`, an already available
completion is returned if the lock is immediately available; a busy lock returns
exit 3 without waiting.

The detached monitor normally writes final status and the final message file.
Watch checks persisted pids as well: if both agent and monitor disappear without
recording completion, it writes a diagnostic, marks the agent failed and reports
`exit_code: null`, since a watcher cannot recover a non-child's exit code. Older
records without `monitor_pid` get a one-second grace period after the agent
disappears so an existing monitor can finish its writes. Records still starting
with a null pid get ten seconds for dispatch to start their monitor.

Watch appends `agent.reported` (and `agent.exited` with `recovered: true` for a
recovered record) to the run's event log. If that write fails, watch still
reports the completion and prints a warning on stderr.

## Events, tasks and phases

```sh
fenrir mark --run example plan --issue 20 --title "Long agent inputs"
fenrir task add --run example card-1 --title "Activity parsers" --owner worker --after plan
fenrir task set --run example card-1 done --ref .fenrir/runs/example/receipts/1-parsers.md
fenrir task set --run example review-1 dropped --note "Superseded by cycle 2"
fenrir task set --run example review-2 done --verdict needs_changes --note "Partial lines are dropped"
fenrir task set --run example card-1 rework --by review-2 --note "Handle partial lines"
```

Each run has an append-only event log, `.fenrir/runs/<id>/events.jsonl`: one
JSON object per line with `at` (UTC ISO), `run`, `source` and `type`. Task
state, agent state and the workflow phase are computed from it.

| Source | Type | Fields | Written by |
| --- | --- | --- | --- |
| `cli` | `agent.dispatched` | `agent`, `attempt`, `role`, `kind`, `branch`, `task`, `resumed`, `new_session?`, `home?`, `model?`, `effort?`, `sent?` | dispatch, before the monitor starts |
| `cli` | `agent.started` | `agent`, `attempt`, `pid` | monitor |
| `cli` | `agent.session` | `agent`, `attempt`, `session_id` | monitor, once per attempt |
| `agent` | `agent.activity` | `agent`, `attempt`, `kind`, `summary`, `detail?`, `item?`, `state?` | monitor, while the agent runs |
| `agent` | `agent.model` | `agent`, `attempt`, `model` | monitor, when the stream names a model |
| `agent` | `agent.usage` | `agent`, `attempt`, `usage` | monitor, while the agent runs |
| `cli` | `agent.exited` | `agent`, `attempt`, `status`, `exit_code`, `recovered`, `reply?` | monitor; dispatch on a failed start; watch on recovery |
| `cli` | `agent.reported` | `agent`, `attempt` | watch |
| `host` | `task.added` | `task`, `title`, `owner`, `after`, `branch?` | `fenrir task add` |
| `cli` | `task.issue` | `task`, `issue`, `url` | `fenrir ticket create` |
| `host` | `task.status` | `task`, `status`, `note?`, `ref?`, `verdict?`, `by?` | `fenrir task set` |
| `host` | `phase.marked` | `phase`, `note?`, `title?`, `issues?`, `level?` | `fenrir mark` |

Activity is the adapter's normalized view of the vendor stream (see
[Agent adapters](#agent-adapters)): `kind` is `command`, `file_change`, `tool`
or `message`; `summary` is one line of at most 240 characters; `detail` holds at
most 4096 characters; `item` links the start and end of one action and `state`
is `started`, `completed` or `failed`. Reasoning text is never recorded; the raw
stream stays in the agent log.

`agent.dispatched.sent` describes what the agent was given: `file` in the run's
`messages/` holds the exact text (role instructions, prompt, attached diff),
`start` and `end` bound the prompt in it, `excerpt` is the prompt's first 1000
characters and `chars` its length. `agent.exited.reply` describes the final
message the same way (`file`, `excerpt`, `chars`). Logs from before these fields
lack them, as does an exit whose monitor never got a final message
([ADR 0008](decisions/0008-handover-messages.md)).

`agent.dispatched.model` is the role's configured model; `agent.model` is the
model the vendor's stream names (Claude Code does; Codex and agy do not).
`agent.dispatched.effort` is the effort set in the configuration, also when it is
set in `launch_args`. It is what fenrir passed on: a vendor may treat a level that
the model lacks in its own way. Without a setting the field is absent, because
the vendor's own configuration then decides.
`agent.dispatched.home` is the name of the [home](#homes-an-account-per-role) the
agent runs in. `new_session` marks a resume that started a new vendor session
(`resumed` is then `false`) and says why: `home` (its directory is gone),
`provider` (the provider id changed) or `requested` (`--new-session`).
`agent.usage.usage` is the attempt's cumulative usage so far, so the latest
record replaces earlier ones: `input_tokens` (including cached input),
`cached_input_tokens`, `output_tokens`, `reasoning_tokens`, `context_used`,
`context_size` and `cost` (`{ amount, currency }`). Each field is present only
when the vendor reports it, never as a stand-in 0. A resumed attempt counts only
its own usage, also where the vendor reports session totals. The monitor writes
usage at most once every 5 seconds and the latest value before `agent.exited`.

Every event is one write in append mode, so concurrent monitors and commands
need no lock and each line lands whole. Readers skip lines that do not parse
(for example a line still being written). Monitor and watch never fail an agent
or a completion because the event log could not be written: the monitor notes
the failure once in the agent log, watch prints a warning. `run.json` remains
the record of agent state.

For each attempt the log holds `agent.dispatched`, then at most one
`agent.started` and `agent.session`, activity, model and usage records, and
exactly one `agent.exited`.
An attempt that never spawned has no `agent.started`. The monitor and dispatch
write an attempt's last events before `run.json` shows it finished, so the
`agent.reported` that watch writes always follows `agent.exited`.

The log holds local paths, commands and message text.

**Tasks.** `fenrir task add <task> --title <text> --owner <who> [--after <task>]...`
registers a task. Task ids follow the run id rules; the owner is `host`, `user`
or a configured role; each `--after` task must already exist; a
duplicate id or self-dependency is exit 1. `--branch <branch>` makes the task a
[sub-ticket](#sub-tickets). `fenrir task set <task> <status>`
records a status: `planned`, `ready`, `running`, `checking`, `rework`,
`waiting-user`, `done`, `failed` or `dropped`. `waiting-user` (what the user must
decide), `rework` (what is wrong), `failed` and `dropped` (why) require
`--note`, and so does `--verdict needs_changes`. `--ref <path>` is resolved from the caller's directory, must be inside
the project and is stored project-relative with forward slashes.

`--verdict passed|needs_changes` records a review outcome and is only valid
with status `done`. The latest recorded verdict persists when a later status
omits it; a new dispatch for that task clears it. `--by <task>` names the task
whose check sent this task back and is only valid with status `rework`. It
must be a valid task id, differ from the task being updated, and already be
registered in the same run. Invalid flags exit 1 without appending an event.
The `task.status` event includes `verdict` and `by` only when supplied.

A task's status is the last of:

- `planned` or `ready` from `task.added` and any later `task set planned|ready`:
  `ready` once every `--after` task is `done`, otherwise `planned`;
- `running` when a dispatch links an attempt to it;
- `checking` when that attempt exits while the task is `running`, successful
  or not: only the host accepts the work (`done`) or sends it back (`rework`),
  and an exit recorded after the host's decision does not change it;
- the status set by `fenrir task set`.

**Phases.** `fenrir mark <phase>` records the workflow phase: `plan`,
`signoff`, `build`, `review`, `ci` or `merge`. `--issue <n>` (repeatable)
names the GitHub issues the run works on and `--title <text>` the
requirement's title, both for the tracking board; numbers are positive
integers, deduplicated and sorted, and a blank title is exit 1. The latest
mark that carries a title or issues replaces the earlier value.

`--level lite|full` records the level of the run. In a managed run, set the
initial level with `host start --level`. The latest record wins. `status` and
the board show it. Changing the level of a managed run is exit 1 until the user
has answered a question after the last level was recorded.

At `lite`, the host dispatches one card. It asks for plan sign-off when there
are options the user would notice, the ticket lacks acceptance criteria, or
existing data, configuration or commands change. After the host's check,
docs, text, style and test changes go straight to CI. Other code changes get one
review alongside CI. Code changed to resolve a merge conflict is reviewed again.

At `full` and without a recorded level, the host and a partner write
independent plans. The partner reviews the merged plan once, the user signs off
with its findings at hand, and the host can split the work into
[sub-tickets](#sub-tickets).

At both levels, a new or changed user interface that needs sign-off gets two
prototypes, one from the host and one from the partner. The user picks one or
asks for parts of both. One rule, in §4.4 of the skill, decides which findings
go back to the worker; the PR lists the others. At `lite`, the host can send
back one correction automatically across its checks and review.

Both levels run affected tests locally and the full suite in CI. Without CI
the host runs the suite before merge. The user agrees to every merge. See the
[skill](../skills/fenrir/SKILL.md), [ADR 0012](decisions/0012-lite-and-full.md),
[ADR 0013](decisions/0013-more-work-for-the-plan-partner.md) and
[ADR 0014](decisions/0014-sub-tickets.md).

`fenrir mark merge` is exit 1 while the latest review verdict of the run is
`needs_changes`. A later review must pass, or a task with `--owner user` and
`--after <that review>` must be `done`. When a `lite` review requested a
correction, use the user's merge decision for that task.

With several [managed hosts](#managed-host) (`host.max_open` above 1), `mark
merge` of a managed run is also exit 1 while its branch lacks the latest commit
of the base branch. On GitHub this needs an open or merged pull request. The
check uses the network and also applies in a batch.

In a managed run with [sub-tickets](#sub-tickets), `mark merge` is exit 1 while the
branch of one is not merged into the run's branch or its worktree has uncommitted
changes, whatever `host.max_open` is.

**Batches.** `fenrir task batch --run <id>` records any number of these updates
in one call:

```sh
fenrir task batch --run example <<'EOF'
set signoff done --note "Option A"
mark build
add card-2 --title "Fix #20: long inputs" --owner worker --after signoff
add receipt-2 --title "Check card 2" --owner host --after card-2
EOF
```

Each line is an entry: `add`, `set` or `mark` with the arguments and options of
the single command, without `--run`. The entries take effect in order, and the
rules of the single commands apply to each with the earlier ones in place, so a
task can depend on one added above it. If any entry is invalid, the command is
exit 1, records nothing and lists every problem with its line number; the
corrected batch can be run again as a whole. A valid batch is one write to the
event log under the state lock.

Text with spaces is quoted: in `"…"`, `\"` and `\\` stand for a quote and a
backslash; `'…'` is taken literally. Quoted text may span lines. There are no
comments and no variables: `#20` and `$HOME` are plain text. Blank lines are
skipped.

The input must be UTF-8; anything else is exit 1. How to pass it depends on the
shell:

- Bash (also Git Bash): in the command, as above. Keep the quotes around `'EOF'`,
  or Bash expands the text first.
- PowerShell: save the lines as a UTF-8 file and pass `--file <file>`, resolved
  from the caller's directory. PowerShell has no `<<'EOF'`, and Windows
  PowerShell 5.1 turns non-ASCII text into `?` in a pipe, which fenrir cannot
  detect. Its `Set-Content` does not write UTF-8 by default either: add
  `-Encoding utf8`.

`task` and `mark` need no earlier dispatch: on a new run they create the run directory and event log but
no `run.json`, and do not change `current-run`. `task add`, `task set` and
`task batch` validate against the log under the state lock; `mark` only appends.
`task add`, and a batch with an `add` entry, read the configuration for role
names, and `mark merge` in a managed run reads `host.max_open`; the others need
no configuration.

## Sub-tickets

A run at level `full` can split its work into sub-tickets that several workers
build side by side ([ADR 0014](decisions/0014-sub-tickets.md)). A sub-ticket is a
task with a branch of its own:

```sh
fenrir task add --run example export --title "Export endpoint" --owner worker --branch feat/orders-export
fenrir ticket create --run example --task export --title "Export endpoint" --body-file export.md
fenrir dispatch --run example --role worker --branch feat/orders-export --from feat/orders --prompt-file card.md --task export
```

```yaml
sub_tickets:
  max_parallel: 2   # workers at once, 1 to 10
  max_count: 4      # sub-tickets of a run, 1 to 20
```

**`task add --branch`** is exit 1:

- at level `lite`;
- for an invalid name, the run's own branch, or the branch of another task;
- for a name below or above one of these, such as `feat/orders/export` beside
  `feat/orders`: Git cannot store both;
- when the run has `max_count` sub-tickets that are not dropped.

**Slots.** A dispatch for a sub-ticket needs its branch. At most `max_parallel`
agents work on sub-tickets at once; other agents do not count.

- **Managed run:** a dispatch beyond the limit waits and prints `Queued`. The
  supervisor starts the next one when a worker ends, from the state of the run's
  branch at that moment. Resumes wait in the same way.
- **Without a managed host:** it is exit 1 and names the running agents. A new
  branch needs `--from`.

**When the managed host is woken.** Once, when nothing runs or waits any more. At
once, while the others run on, when an agent fails, when its final message starts
with a `STATUS:` other than `done`, or when a waiting one cannot be started. The
others that wait stay. `host resume` continues a batch without waking the host,
unless its last turn was interrupted; `host stop` drops what waits.

**`ticket create`** creates the sub-ticket on GitHub and prints `#<n> <url>`:

- It creates the issue from `--title` and `--body-file`, links it under
  `--parent <n>`, by default the only issue the run has recorded with
  `mark --issue`, and sets `blocked by` for each `--after` task that has an issue.
- It can be repeated. It finds its issue in the event log, or by the marker
  `<!-- fenrir:<run>/<task> -->` in the bodies of the 100 newest issues, and adds
  only what is missing.
- When the issue cannot be linked under the parent it is exit 1; a repeat links
  it. When `blocked by` cannot be set it warns and is exit 0.
- Without a GitHub remote it is exit 1. The run works without it.
- It never edits, closes or deletes an issue.

`fenrir status` shows the branch and issue of each sub-ticket.

## Managed host

By default the host of a run is the conversation that runs the fenrir skill.
With a `host` section in the configuration, fenrir starts a separate headless
session for each run and closes it when the run is finished, so a run never
inherits the context of the one before it
([ADR 0009](decisions/0009-managed-host.md)).

```sh
fenrir host start --run example --branch feat/example --prompt-file requirement.md --level lite
fenrir host start --run second --branch feat/second --prompt-file next.md --level full --after-run example
fenrir host wait --run example --timeout 600
fenrir host answer --run example --task signoff --file answer.md
fenrir host check --run example
fenrir host resume --run example
fenrir host stop --run example --reason "Superseded"
```

**Configuration.** `fenrir setup --host` drafts this section and adds it after
confirmation. Everything the host may do is in its `launch_args`:

```yaml
host:
  kind: claude              # the only kind so far
  model: example-model      # optional
  effort: high              # optional
  launch_args: [--permission-mode, default, --allowedTools, "Read,Bash(git:*)"]
  max_turns: 30             # then the host is blocked; resume allows as many again
  max_open: 1               # hosts open at once in this project, 1 to 10
```

Flags that turn permission checks off are a configuration error. The draft
allows what the skill asks of a host and the project's verification commands,
but not `gh pr merge`. The rules match the start of a command, so they guard
against mistakes and are not a sandbox.

**How it runs.** `start` creates the run, the branch and its worktree, keeps the
requirement as `requirement.md` in the run directory, and leaves a detached
supervisor. The supervisor runs the host one turn at a time (`claude -p`, resumed
in the same session) and wakes it when the agents of the run have ended, one of
them failed, the user answered, or the checks of the pull request finished. No process waits for the
user. Commands that the host runs accept only its own run.

Once the run has its first task, the supervisor also makes sure that the project
has a running [board](#automatic-start).

**Queued cards.** Kept for runs that were started before
[sub-tickets](#sub-tickets); the skill no longer uses it, and a run with sub-tickets
refuses `--after`. The host can queue work that follows on other work:

```sh
fenrir dispatch --role worker --branch feat/example --prompt-file card-1.md --run example --task card-1
fenrir dispatch --role worker --branch feat/example --prompt-file card-2.md --run example --task card-2 --after card-1
```

`--after` names the last link so far: the task of the running agent, or the last
queued task. The command checks what a dispatch checks and starts nothing; it is
exit 1 in a run without an open managed host. `--resume` and `--attach-diff` work
too. The prompt file is read when the entry starts.

The supervisor starts the next entry when the agent before it succeeded and its
final message starts with the line `STATUS: done`. The host is woken once, after the last
one, with all results. If an agent fails, does not report `done` or cannot be
started, the rest of the queue is dropped and the host is woken at once with the
reason. The user's answers wait until then. After an interruption `resume`
continues the chain; `stop` drops it.

**New session after the sign-off.** In a run with a recorded level, the user's
answer to the sign-off starts a new session of the host. It gets the rules, the
requirement, the answer and the path of `plan.md` in the run directory; without that
file the session stays the same. `host.turn_started` then has `fresh: true`.

**New session at the review.** At level `full`, the first news after the first
`mark review` starts a new session too, when the run directory has `plan.md` and
`check.md`. It gets the rules, the requirement and both paths. Later reviews stay
in that session.

Each turn reads the configuration again, so a changed `model` or `effort` applies
from the next turn. After a change of the model that turn probably has to read
the conversation without its cache, which costs more once.

**Several hosts.** `host.max_open` is the number of hosts that may be open in the
project at once, 1 by default. A host is open until it is closed or stopped, also
while it waits for the user or is blocked.

- `start` is exit 1 when the limit is reached, and names the open runs. The limit
  does not affect `resume`, so lowering it stops no open run.
- `start` and `dispatch` are exit 1 for a branch that an open host of another run
  uses, also for one of its sub-tickets, or in whose worktree an agent of any run
  works.
- Follow each run with its own `wait`.
- Each host and its agents use tokens at the same time. The board shows the usage
  per run.
- The hosts share the machine. Tests that use a fixed port or a shared database
  can disturb each other.

**Before a merge.** GitHub does not rerun a pull request's checks when another one
is merged. `check` is exit 0 when the run can be merged now, and otherwise exit 2
with the reasons:

- there is no open pull request, or its head is not the branch's last commit;
- a check is pending or failed. A pull request without checks passes, and the
  output says so;
- the branch lacks the latest commit of the base branch;
- the feature worktree has uncommitted changes;
- the branch of a sub-ticket is not merged into the run's branch, or its worktree
  has uncommitted changes. Dropped sub-tickets and deleted branches do not count.

Without a GitHub remote only the last three apply, against the main checkout's
branch at the time of `start`. `check` changes nothing and cannot stop a merge made
directly on GitHub; branch protection can, by requiring branches to be up to date.

**Preflight.** The first turn runs `fenrir status`, `git status` and `git status`
in the worktree. If their results are missing from the output, the host is
blocked before it gets the requirement. Common causes:

- Claude Code offers no shell. On Windows it needs Git Bash; if Git is not in
  its default location, set `CLAUDE_CODE_GIT_BASH_PATH` to Git's `bash.exe`.
- A hook in the user's Claude Code settings rewrites commands, so `Bash(git:*)`
  no longer matches. `note` shows the rewritten form to allow.

**Sign-off.** A managed `lite` run can mark `build` without marking `signoff`
when the skill does not require a plan. If it marks `signoff`, or the run is
`full` or unlevelled, `fenrir mark build` requires a user answer after the
`signoff` mark. Only the plan partner can be dispatched before `build`.

**Review and CI.** A managed host can dispatch review in the same turn that
opens the PR. The supervisor delivers the review result and then reports CI
for the PR commit. Without a review, it reports CI after the PR opens. Wait
for both when review is required before asking for the merge.

**Events.** `wait` blocks until the front has something to do and prints one JSON
object with `run`, `title` (from `fenrir mark --title`, or null), `state`,
`questions` (`task`, `title`, `text`), `reason`, `note`, `denied`, `message`,
`turns`, `board` (the line about the [board](#automatic-start), or null) and
`summary_file`:

| `state` | Exit | Meaning |
| --- | --- | --- |
| `waiting-user` | 0 | Tasks wait for the user's decision; pass it on with `answer` |
| `closed` | 0 | The run is finished; its result is in `summary_file` |
| `stopped` | 0 | The run was abandoned |
| `blocked` | 2 | An answer cannot help; fix the cause in `note`, then `resume` |
| `interrupted` | 2 | The supervisor is gone, for example after a restart; `resume` |

A timeout is exit 3. `reason` is `preflight`, `permission`, `no-progress`,
`max-turns`, `turn-failed` or `error`. With several questions, the host is woken
once all of them have an answer. After an interruption, `resume` hands over
agent results and answers that no finished turn received.

**Closing.** The supervisor closes the host when all of this holds:

- every task is `done` or `dropped`, and at least one is `done`;
- the branch is merged: a merged pull request contains its last commit or,
  without a GitHub remote, the main checkout's branch does. A branch without a
  commit of its own has nothing to merge;
- no agent runs, and the worktree has no uncommitted changes;
- the branch of every sub-ticket is merged into the run's branch, and its worktree
  has no uncommitted changes;
- `summary.md` exists and has at most 6000 characters.

If something is missing, the host is told; after two reminders that change
nothing it is blocked. State is in `host.json` and `host.beat` in the run
directory, the raw output of each turn in `logs/host-<turn>.log`. `host.*` events
in the event log let the board show the host's state, turns and cost;
`host.turn_started` names the model and effort the turn was started with, when
the configuration sets them.

## Board

```sh
fenrir board
fenrir board --run example --port 4400
fenrir board --spec 42
fenrir board --out board.html
fenrir board --out board.html --run example
fenrir board --stop
```

`board` serves a page of this project's runs on `127.0.0.1` and
prints its URL (with `#run=<id>` when `--run` is given). It runs until
interrupted (Ctrl+C) or ended with `--stop`, and needs no configuration: it
works in any Git repository, from the main checkout, a linked worktree or a
subdirectory, and shows an empty state when there are no runs.

A project has one board. When it already runs, `board` prints its address and
exits; `--port` with another port is then exit 1. `--stop` ends the project's
board, however it was started, and is exit 0 also when none runs.

### Automatic start

A managed run starts the project's board in the background when none runs, and
opens it in the browser. This happens when the run records its first task, so the
page has something to show; a run that ends before that starts nothing. After
`fenrir host resume` of a run that has tasks it happens at once. To turn this off:

```yaml
board:
  auto_start: false
```

- **Browser:** opened only when no board ran before. A board that already runs,
  also one started by hand or on another port, opens no page, and neither does one
  that replaces a board of another version. After a fresh start fenrir first waits 3
  seconds for a page that is still open from an earlier board; if one reconnects, no
  second page is opened.
- **Open pages** reconnect to a new board on the same port and reload, so they run its
  version. They ignore a board of another project.
- **Address:** `host start` and `host resume` print it when a board already runs.
  Otherwise `fenrir status --run <id>` shows it once the board has started, and
  `fenrir host wait` has it in `board`. `fenrir board` always prints it.
- **Port:** 4317, or a free one when it is taken. A board that replaces another one, or
  follows one that was killed, tries that one's port first.
- **End:** a board started this way ends after 30 minutes in which no board page
  is open and the project has no open run. A run with a managed host is open
  until the host is closed or stopped, also while it waits for the user. Any
  other run is open while an agent of it runs and for 30 minutes after its last
  event. A board started by hand runs until it is ended.
- **After an update of fenrir:** a board keeps the code it was started with. The
  next managed run with a first task, `host resume` or `fenrir board` replaces an
  automatically started board of another version. For one started by hand fenrir only
  says that it should be restarted.
- **Failure:** a board that cannot start, or a browser that cannot be opened, does not
  affect the run. The reason is shown where the address would be.
- **Not started:** when `CI` is set (other than `0` or `false`), in an SSH
  session, on Linux without a graphical session, or with
  `FENRIR_BOARD_AUTO_START=0`.
- **Files:** `fenrir-board.json` (process and port) and `fenrir-board.log`
  (warnings of the last automatically started board) are in the repository's Git
  directory, not in the working tree.
- **Older boards:** a board started by a fenrir without this feature is not
  recognized. End it by hand; until then a second board runs on another port.

The home page is a tracking board with Todo, Plan, Build, Review, Ship and Done columns. Waiting work is highlighted; Done shows six cards until expanded. Requirements without a run open their GitHub issue. The card of a run with a managed host shows the host's state and, once reported, its own estimated cost, without that of the agents. There is no rail or Spec tab, and `#unfiled` goes home.

- **Labels:** the card of an issue or spec in Todo shows its GitHub labels in one
  line, with their names and colors. Those that do not fit are counted (`+2`); the
  tooltip names them all. A change on GitHub shows after the next poll. The board
  does not change labels.
- **Level:** the card of a run at `full` is marked `Full process`; one at `lite`
  has no mark.
- **Before the first record:** a run is titled by the first heading of its
  requirement until the host records a title, and says that the host is reading
  the requirement and preparing the work. When the host is blocked, stopped or
  interrupted before that, the board says so instead.

What matters at a glance has the same color on every page: issue numbers are blue,
money is green-blue, each role has a color of its own, the current phase is filled,
and finished phases have a green line. Yellow is only for what waits for you.

The top bar shows the logo, which leads to the tracking board, the project and the connection. Off the home page it also has a button for work that waits for the user.

Sub-tickets are shown inside their parent's card and have no card of their own: a
strip of numbers with the status of each, and below it a list with titles, the
agent at work and what a waiting one waits for. Once all are done only the strip
stays. With more than six, the finished ones fold into one cell and the list shows
the four that matter most; the cell unfolds all. A cell or a row opens the
sub-ticket (`#run=<id>&task=<task>`, or `#spec=<n>&task=<task>`), the rest of the
card opens the run. The list is that of the run, or the direct sub-issues of the
card's own issue when the run has no sub-tickets.

The header of a run or spec page starts with **← Tracking**, the way back. Below it
is the issue number, which opens the issue on GitHub when the repository is known,
then the title. For a run, the line at the right of the number shows:

- **Host:** the state of the managed host, until the run is closed. Its tooltip has
  the turns and the model.
- **Tokens in, out:** of the whole run, the agents and the host together.
- **Cost:** what the vendors reported for the whole run. `$2.53+` is a lower bound:
  some agents reported usage but no cost. Without any reported cost there is no
  amount. fenrir does not compute prices itself.

A spec shows its finished tickets there instead, with a progress bar. A run has no
bar, because tasks are added while it runs; its card shows the count (`5/5`).

A run page is titled by its requirement and shows the phase strip, anything
waiting for the user, the latest decisions (notes from `fenrir task set --note`
and `fenrir mark --note`), the workflow, and a caption narrating the latest
step. A switch in the workflow header shows the tasks as a graph by owner and
dependency, the messages, or the tasks as a list (open work first). In the graph
a task with a running agent shows what the agent is doing. A graph wider than the page scales down to 0.75 and
then scrolls; it opens at the live task, and lane names stay visible while
scrolling.

The agent dock on the right is collapsed to a strip by default: one dot per
agent attempt (live ones pulse) and the number of live agents. Open, it shows
each attempt with its model (or `vendor default`), its effort when fenrir set
one (`example-model · high`), tokens, cost, context use
when the vendor reports it, and live activity (long paths keep their last two
parts), plus the run's files. Selecting a task opens the dock with the task's
details and its attempts; closing the task collapses a dock that it opened.
Live updates never open the dock, and its open or collapsed state is
remembered. Runs without an event log show their agents from `run.json`.

**Messages.** The messages view shows what was handed over, in order: the host's
dispatches on the left; agents' replies and the user's answers on the right; the
host's judgments (sent back, passed, notes) between them; and at the end what
each running agent is doing.
- **Whole text.** A card shows the start of a message and opens to all of it,
  with the attached diff and the role instructions folded below.
- **Filter.** The names above the messages narrow them to one participant.
- **Older runs.** A dispatch from before sent texts were kept says so. A reply
  shows the agent's last recorded message.
- **Limits.** Questions, answers and judgments are the notes given to
  `fenrir task set`; the conversation between the host and the user is not
  recorded.

**Settings.** The Settings button in the header of the home page and of a run page
opens a panel with two tabs, Models and Configuration. A choice in either saves
at once to the configuration file in use. Comments and every other key are kept.
The file belongs to the project, so the choice applies to all its runs.

**Models** has the managed host, when one is configured, and every role, each with
a model and a reasoning effort.
- **Changing a model.** Clicking a model opens a menu: the candidates from
  `agents.<kind>.models`, the models the vendor's CLI lists (only `agy models`
  does), the models this project's runs used, the default, and a field for any
  other name.
- **Changing the effort.** One click on a level of the vendor. fenrir does not
  check whether the model supports it. An agy model with the level in its name,
  such as `example-high`, changes to its sibling, such as `example-medium`.
- **Default** means that fenrir passes nothing and the vendor's own
  configuration decides. fenrir does not read it, so the board does not name it.
- **Changing the account.** A role whose vendor has
  [homes](#homes-an-account-per-role) on this computer has a row with their names
  and the default account. Agents already started stay in their home; new ones
  use the choice. The managed host has no such row.
- **What a choice writes.** Only `model`, `effort` and `home` of that role, or
  `model` and `effort` of `host`.
- **When it applies.** A role uses it from its next dispatch or resume, the
  managed host from its next turn. A running step is not affected.
- **Read-only cases.** A model or an effort set in `launch_args` is shown
  locked, each on its own.

**Configuration** shows the rest of the configuration, with a mark on the values
that the file does not set. These can be changed:

| Setting | Values | Applies |
| --- | --- | --- |
| `host.max_open` | 1–10 | at the next `fenrir host start` |
| `host.max_turns` | 1–500 | at the next `host start` or `host resume` |
| `sub_tickets.max_parallel` | 1–10 | at the next dispatch |
| `sub_tickets.max_count` | 1–20 | at the next new sub-ticket |
| `review.max_cycles` | 1–2 | when the host next reads the configuration |
| `board.auto_start` | on, off | at the next automatic start |

- **Missing sections.** A missing `sub_tickets` or `board` section is
  added to the file. A missing `host` section is not, and its settings are not
  shown: without it your conversation is the host.
- **Read-only.** Vendors, role instructions, launch arguments, commands, model
  candidates and optional skills change only in the file, because they decide
  what is executed and with which permissions. `verification` is not shown.

A hand edit of the file shows up on open pages; saving over it is refused and the
page reloads the file. When the file is missing or invalid, the panel shows the
reason and nothing can be changed.

These are the only changes the board makes ([ADR 0007](decisions/0007-board-role-model-config.md),
[ADR 0011](decisions/0011-account-per-role.md)).
It never dispatches, and writes no run state. The writes are:

| Route | JSON body, besides `"revision": string` |
| --- | --- |
| `PATCH /api/config/roles/<role>` | `"model"`, `"effort"`, `"home"`: string or null |
| `PATCH /api/config/host` | `"model"`, `"effort"`: string or null |
| `PATCH /api/config/settings` | the settings above by name, such as `"host.max_turns": 40` |

Each needs at least one field. Another field is refused with 400, a value out of
range with 422. A request must carry:
- the page's origin;
- the token the server embeds in the page it serves (a new one per start);
- the revision (sha256) of the file the page last read: 409 when the file
  changed since.

Every other request method is refused with 405. A static export
(`--out`, below) has no token, shows models and efforts read-only and contains
nothing of the Configuration tab.

- Graph: one lane per owner (`user` and `host` first, then roles in order of
  first registration, each with the agent kind it ran), one column per
  dependency depth. Nodes keep their place as their status changes. An edge
  from a review closed with `--verdict needs_changes` to a task registered
  after the review's agent was dispatched (after the verdict when no agent ran
  it) is drawn as sent back; with `--verdict passed`, as passed.
  A `rework` recorded with `--by` draws an arc from the judging task back to
  the reworked one, faded once that task is done. From the second attempt a
  node shows its attempt count; a node whose latest agent attempt failed is
  outlined as failed until the host decides. Runs recorded before `--verdict`
  and `--by` existed show ordinary edges.
- Transitions: when a live update or a replay step changes the graph, new
  tasks fade in, finished ones confirm, failed attempts flash, and a dot
  travels along each edge the work passes and along a new send-back. They are
  skipped on the first view of a run, run switches, jumps in the replay, with
  motion set to still, with reduced motion, and while the tab is hidden.
- Replay: steps through the run's workflow events (tasks, statuses, agent
  dispatches and exits, phases) from the start, keeping the whole run's
  layout; play or pause (also Space), step back or forward, drag the position,
  speed `1×`, `2×` or `4×`. The caption describes each step. The graph and the
  messages both replay; the task list does not.

- Port: `4317` by default; if it is taken, a free port is used. An explicit
  `--port` that is taken is an error (exit 1). `--port 0` picks a free port.
- Updates: the board reads each run's `events.jsonl` incrementally about once a
  second and pushes changes to the page over Server-Sent Events. A line still
  being written is picked up once complete; unreadable lines are counted and
  shown as a warning.
- Configuration only: the board never writes run state, never takes the state
  lock, and never dispatches. Apart from the three `PATCH` routes above, only `GET`
  and `HEAD` are accepted.
- Vendor CLIs: when a role uses agy, the live board runs `agy models` in the
  background, once, and again when the configured command changes. If it fails,
  the board prints a warning, offers the other models and tries again after 10
  minutes at the earliest.
- Local only: it listens on `127.0.0.1` and rejects requests whose `Host` is not
  `127.0.0.1:<port>` or `localhost:<port>`. The page loads nothing from the
  network.
- Files: the page can open the run's host-written files (`*.md` at the run
  root and in `cards/`, `receipts/`, `reviews/`, `prompts/`, files under
  `prototype/`) and every `--ref` recorded for a task, up to 256 KiB each.
  Agent logs, `run.json` and `events.jsonl` are never served; `messages/` only as
  the messages of a known agent attempt, up to 256 KiB each.

Specs (GitHub issues with sub-issues) appear next to the runs when the
project has a GitHub remote and `gh` is installed and logged in:

- Polling: only while a page is open, first when it connects, then every 30 s.
  Open issues and issues closed in the last 30 days are listed each time; a
  spec's tree is fetched again only when it or an issue in it changed, and
  comments only for changed tickets. Nothing is written to disk or GitHub.
- Specs are root issues with sub-issues; every issue in the tree is a
  ticket, a ticket with its own sub-issues shows their progress, and
  progress counts leaf tickets. Open issues with neither a parent nor
  sub-issues appear as tracking cards. Specs closed in the last 30 days
  follow the open ones.
- Ticket status, first match: closed (`NOT_PLANNED` or `DUPLICATE` →
  `dropped`, else `done`); `ready-for-human` or `needs-info` →
  `waiting-user`; a first-version `sop:*` stage label (`sop:design`,
  `sop:build`, `sop:review` → `running`; `sop:design-gate` → `checking`;
  `sop:accept` → `waiting-user`; `sop:rework` → `rework`); an open blocker →
  `planned`; an open linked pull request → `running`; otherwise `ready`.
  Plain issues without labels work; labels, assignees and
  `<!-- sop:... -->` comment markers add detail (verdict, cycle, a timeline).
- Graph: one column per blocking depth; lanes by `role:*` label when the
  spec uses them, else by assignee when two or more people are assigned,
  else by the parent issue. Specs with more than 12 tickets open on the
  remaining work; "Show done" adds the rest.
- Without a GitHub remote, without `gh`, or when `gh` is not logged in, the
  Todo column says so in one line and runs work as
  before. Without a GitHub remote nothing is polled; a missing or logged-out
  `gh` is checked again every 5 minutes, so installing or logging in needs
  no restart. On GitHub errors the last synced specs stay and polling backs
  off.

### Static export

`fenrir board --out <file>` reads the board once and writes it to one HTML file
instead of serving it, prints the file's absolute path and exits. The path is
relative to the current directory; its directory must exist, and an existing
file is replaced (written to a temporary file beside it, then renamed).

- **What the file holds:** the overview, every run with its details and its
  event log, and the specs as of the export. With `--run` or `--spec` the file
  opens on that page when its address has no `#` part; a run or spec
  that is not on the board opens the overview, with a warning.
- **Offline:** the file needs no server and loads nothing from the network; its
  Content-Security-Policy is a `<meta>` tag that allows no connections. Replay
  works as on the live board: each step is computed in the page from the
  embedded event log.
- **Messages:** cards show the recorded start of each message (1000 characters);
  the rest, role instructions and attached diffs are not embedded.
- **What it leaves out:** run files (plans, cards, receipts, reviews, prompts)
  are not embedded, except the first heading of a requirement; their chips show
  the path only. Agent logs and `run.json`
  are not embedded; worktree paths in agent activity are made relative. Models
  and efforts are read-only, no vendor CLI is asked for its models, and nothing updates after the export: the top bar shows
  `snapshot` with the export time, and elapsed times stop at that time.
- **Specs:** read from GitHub once, as the live board does. When they cannot be
  read, the export still runs without them and prints a warning.
- **Sharing:** the file contains the event log's text (task titles and notes,
  agent commands, and the start of prompts and replies). Check it as you would the run directory before
  sharing it.
- `--out` with `--port` is an error (exit 1), as are a directory, a missing
  directory and an empty path.

A run or spec named by `--run`, `--spec` or the page address (`#run=<id>`,
`#spec=<n>`) stays selected until it appears; only one that was shown and then
disappeared is replaced. The language selector lists the languages the page
ships; the server sends messages as codes, so they follow it.

HTTP API (JSON unless noted): `GET /api/board` (which board this is: `app`, `id`,
`pid`, `root`, `build`, and `started_by`, `auto` or `user`); `GET /api/pages`
(`connected`: whether a page has connected since the board started); `GET /api/overview` (runs, specs, unfiled
issues, tracker state, and `tracking`: requirement cards in the columns
`todo`, `plan`, `build`, `review`, `ship` and `done` with counts; a run's
issues are those it recorded, else the issues whose closing PR comes from one
of the run's branches; one card per run, then specs and issues without a run;
cards and run summaries carry `sub_tickets` (`id`, `number`, `url`, `title`,
`status`, `after`, `lane`), and an issue recorded as one has no card;
cards in `todo` carry the issue's `labels` (`name`, and `color` as six hex digits or null);
run summaries carry `title`, `requirement_title` (the requirement's first heading), `issues`, `branches`, `started_at` and
`latest_lane`); `GET /api/runs/<id>` (`?until=<n>` for the run as of
its first `n` events; each lane carries `model`, `model_source` (`agent`,
`config` or `null`), `effort`, `home` (a name or `null`), `new_session` and `usage`, and `summary.usage` adds tokens and same-currency
cost over all lanes); `GET /api/runs/<id>/file?path=<project-relative
path>`; `GET /api/runs/<id>/message?agent=<name>&attempt=<n>&side=sent|reply`
(`text`, `role`, `attached`, `truncated`); `GET /api/specs/<n>`; `GET /api/events?run=<id>` or `?spec=<n>`
(Server-Sent Events: `board` with the board's `id` on connect, and `overview` and
`run` or `spec`, sent on connect and on change; `project` names the project the
page belongs to, and a board of another one drops the connection).

## Configuration

Configuration is `<project>/.fenrir/config.yaml`; `fenrir setup` drafts it.
Paths in configuration are project-relative; executable overrides may also be
binary names on PATH.

The legacy `<project>/.agents/fenrir.yaml` is still read when
`.fenrir/config.yaml` does not exist, and `doctor` warns; `fenrir setup` moves
it. Both files at once is an error.

```yaml
roles:
  worker:
    packet: worker
    kind: codex
    model: example-model
    effort: high
    launch_args: [--sandbox, workspace-write]
  planner:
    packet: plan-partner
    kind: agy
  reviewer:
    instructions: .fenrir/roles/reviewer.md   # a project's own packet
    kind: codex
plan_partner: planner
review:
  role: reviewer
  max_cycles: 2
verification:
  lint: pnpm lint
  type_check: pnpm type-check
  test_cart: pnpm exec vitest run test/cart.test.ts
  test_all: pnpm test
  build: pnpm build
skills:
  optional:
    - name: task-splitter
      source: skills/task-splitter
      fallback: Split tasks using the built-in task card instructions.
agents:
  agy:
    command: gemini-wrapper
```

- `roles` must contain at least one named role. Each role requires a `kind`
  (`claude`, `codex` or `agy`) and exactly one source of instructions:
  - `packet`: a built-in role packet (`plan-partner`, `worker` or `reviewer`),
    read from the installed fenrir, so it updates with fenrir;
  - `instructions`: a project file, usually under `.fenrir/roles/`. fenrir never
    overwrites it. To change a packet, copy it from the skill's `roles/` there.

  `launch_args` is an array of strings, defaults to `[]`, and is preserved
  verbatim. The loader does not add sandbox or permission arguments.
- `model` is optional. The adapter passes it as the vendor's model flag on new
  and resumed attempts; without it the vendor's default model applies and fenrir
  reads no vendor configuration. It must not start with `-`, and setting the
  model in `launch_args` as well (`--model`, or Codex `-m` / `-c model=…`) is a
  config error.
- `effort` is optional: the reasoning effort, passed as `--effort` on new and
  resumed attempts. Without it nothing is passed and the vendor's own
  configuration applies.
  - **Levels** are the vendor's own words: a lower-case letter, then lower-case
    letters, digits, `_` or `-`. fenrir does not check them against the vendor
    or the model.
  - **Set twice** is a config error: in `launch_args` as well (`--effort`, or
    Codex `-c model_reasoning_effort=…`), or, for agy, next to a model whose
    name ends in a level, such as `example-high`.
  - **Codex** has `--effort` in 0.180.0; whether older versions have it was not
    checked.
- `home` is optional, for `codex` and `claude` roles: the name of the
  [home](#homes-an-account-per-role), and so the account, the role runs with.
- `host` is optional and turns on the [managed host](#managed-host).
- `board.auto_start` is `true` by default, also without a `board` section. `false`
  turns off the [automatic start](#automatic-start) of the board.
- `sub_tickets` is optional: `max_parallel` (1 to 10, default 2) and `max_count`
  (1 to 20, default 4), see [Sub-tickets](#sub-tickets).
- `plan_partner` and `review.role` name existing roles. `review.max_cycles` must
  be an integer from 1 to 2. The `lite` workflow uses the review rules in the
  [skill](../skills/fenrir/SKILL.md).
- `verification` maps command names to non-empty shell command strings or
  non-empty arrays of command strings. It defaults to `{}`. List scoped test
  commands for local checks and the full suite separately.
- `runs` was removed: fenrir does not decide what Git tracks. A config that
  still has a `runs` section fails with instructions to delete it.
- `skills.optional` defaults to `[]`. Every entry requires non-empty `name`,
  `source` and `fallback` strings. Skill discovery belongs to `doctor`.
- `agents` accepts `claude`, `codex` and `agy`. Each takes an optional
  `command`, which defaults to the kind's name. A command is an executable name
  or path, not a shell command with arguments.
  - **`models`** is an optional list of candidate model names for that vendor's
    roles and host. The board offers them when a model is changed.
  - **Names** follow the `model` rule: not starting with `-`, no control
    characters.
- Unknown fields are rejected, except arbitrary role names and verification
  command names. Empty documents, duplicate YAML keys and invalid types fail.

The exported `@olsondy/fenrir/config` module provides `loadConfig(projectRoot?)`,
`loadConfigWithMeta(projectRoot?)`, `findConfig(projectRoot?)`, `configSchema`,
`agentKindSchema`, `FenrirConfig`, `AgentKind` and `ConfigError`.
`loadConfig` defaults to the current directory, reads that project's
`.fenrir/config.yaml` (or the legacy `.agents/fenrir.yaml`), and returns the
validated config with defaults applied; `loadConfigWithMeta` also returns the
file path and whether it is the legacy one.
Failures throw `ConfigError` with the config file path, failing field paths and
repair instructions; command handlers should print `error.message` to stderr
and return exit 1. The loader checks configuration structure and role references;
filesystem, binary and auth checks belong to `doctor`.

## Homes: an account per role

An agent CLI keeps its login, settings, user-level instructions and sessions in
one directory, its home. With two homes, two roles of one vendor can use two
accounts in one run ([ADR 0011](decisions/0011-account-per-role.md)).

Define the homes once per computer, in `~/.fenrir/homes.yaml`:

```yaml
codex:
  subscription: ~/.codex-subscription
  team: ~/.codex-team
claude:
  work: ~/.claude-work
```

Name one in the project's `.fenrir/config.yaml`:

```yaml
roles:
  worker:
    packet: worker
    kind: codex
    home: subscription
    launch_args: [--sandbox, workspace-write]
```

- **What fenrir does.** It sets `CODEX_HOME` or `CLAUDE_CONFIG_DIR` for that
  agent's process only. A role without `home` gets the environment fenrir itself
  was started with. Antigravity roles and the managed host cannot have a home.
- **The homes file.** Names are 1–64 letters, digits, `_` or `-`, starting with a
  letter or digit. Paths are absolute, on Windows with a drive or as a UNC path,
  or start with `~/`. `FENRIR_HOMES_FILE` names another file.
- **Shared projects.** The project file holds only the name. On a computer that
  does not define it, the configuration stays valid, but the role cannot be
  dispatched.
- **What is shown.** `status` and the board show the name, never the path. fenrir
  opens no file in a home.

**Prepare a home.** Create the directory, then log in once with the variable set:

```sh
mkdir ~/.codex-subscription
CODEX_HOME=~/.codex-subscription codex login
```

In PowerShell:

```powershell
mkdir ~/.codex-subscription
$env:CODEX_HOME = "$HOME/.codex-subscription"; codex login
Remove-Item Env:CODEX_HOME
```

For Claude Code use `CLAUDE_CONFIG_DIR` and `claude auth login`. A new home starts
without the settings and user-level instructions of the default one; copy what
the role needs. On Windows, each Codex home needs its own setup of the
[elevated sandbox](#codexs-sandbox-on-windows). Then run `fenrir doctor`.

**Open sessions.** A session exists only in the home it was started in:

- Changing a role's `home`, or the path behind a name, affects new agents. A
  resume stays in the agent's own home.
- `--resume <agent> --new-session` continues the work in the role's present home,
  for example when the first account has reached its limit.
- When the home's directory is gone, a resume starts a new session by itself (see
  [Dispatch and status](#dispatch-and-status)).

### Another provider for one role

When only the provider differs, no second home is needed. Codex takes it from the
role's `launch_args`:

```yaml
launch_args:
  - --sandbox
  - workspace-write
  - -c
  - 'model_provider="acme-relay"'
  - -c
  - 'model_providers.acme-relay={name="acme-relay",base_url="http://127.0.0.1:8080/v1",wire_api="responses"}'
```

- **Use a provider id of your own,** not the name of the gateway behind it. Some
  gateways move the sessions recorded under their own name to another provider,
  and Codex then refuses to resume them. fenrir cannot see this, since it does not
  read Codex's records; continue such an agent with `--new-session`.
- **Changing the id** makes open sessions impossible to resume. fenrir notices
  this and starts a new session with the context.

## Agent adapters

The exported `@olsondy/fenrir/adapters` module provides `getAdapter(kind, config?)`,
the individual `createClaudeAdapter`, `createCodexAdapter` and `createAgyAdapter`
factories, and the `Adapter`, `AdapterOptions`, `AdapterResult`, `Activity`,
`ActivityKind` and `ActivityParser` types.
`getAdapter` reads the executable from `config.agents[kind].command`; without a
config it uses the kind's name. A factory also accepts an executable override.
Executable paths may contain spaces and may point to wrappers.

Every adapter exposes:

- `buildInvocation(task, opts?)` and `buildResumeInvocation(sessionId, prompt, opts?)`:
  return `{ argv, stdin }` (`AgentInvocation`). `argv` is the full command
  without the prompt; spawn its first entry with the rest as args, `shell: false`
  and the worktree as `cwd`, write `stdin` to the child's stdin and close it.
  The prompt never goes through the command line, so its size is not limited by
  argv. Dispatch uses these.
- `buildCommand(task, opts?)` and `buildResume(sessionId, prompt, opts?)`: the
  older form with the prompt as the last argv entry, kept for callers outside
  fenrir. On Windows a command line is limited to 32,767 characters. Ignore or
  close stdin after spawning: Codex reads piped stdin even with a prompt arg.
- `opts.launchArgs`: config's `roles[role].launch_args`, copied verbatim. No
  sandbox or permission args are added. Codex args precede `exec` so global
  options such as `--sandbox workspace-write` also work with `exec resume`.
  Supply launch options in the syntax accepted by the CLI's top-level parser.
- `opts.model`: the role's model. Claude and agy get `--model <model>` after the
  launch args; Codex gets `-m <model>` inside `exec` / `exec resume`. Without it
  no model flag is added.
- `opts.effort`: the role's effort, as `--effort <level>` directly after the model
  flag. Without it no effort flag is added.
- `opts.outputFile`: required for Codex, which passes it to `-o` on both new and
  resumed runs. The caller chooses a unique path and creates its parent
  directory. Other adapters ignore this option.
- `parseSessionId(stream)`: accepts accumulated stdout and returns the first
  session id or `null`. For JSONL, incomplete trailing records are ignored.
- `parseResult(exitCode, output)`: returns `{ ok, finalMessage }`. Parse the
  completed stdout; if a command fails without stdout, pass stderr to retain its
  diagnostic. Success requires exit 0 and a recognized terminal success record;
  null exit codes, missing terminal records and structured errors fail closed.
- `version()`: runs the configured executable with `--version` without a shell,
  returns its version string, and rejects missing binaries, failed probes or
  unrecognized version output. The probe times out after 10 seconds.
- `listModels(cwd)`: only on the agy adapter. Runs `agy models` and returns the
  model ids; rejects when the command fails or takes longer than 15 seconds.
- `createActivityParser()`: returns a parser for one agent attempt. `parse(line)`
  takes one complete stdout line and returns normalized activities
  (`kind`, `summary`, optional `detail`, `item`, `state`); unrecognized lines
  return `[]`. Parsers never return reasoning text. The agy parser buffers
  message text that arrives in pieces across lines.
- `createStreamParser({ baseline? })`: the same parsing, returning
  `{ activities, model?, usage? }` per line: `model` when the line names a new
  model, `usage` when the line changed the attempt's cumulative usage.
  It wraps the activity parser, so activities are the same. `baseline` is what earlier attempts
  of the same session already counted; fields a vendor reports as session totals
  are reduced by it. Codex usage comes from `turn.completed` (session totals),
  agy usage from the finished steps of the attempt (its final `result` covers the
  whole conversation and is used only when no step reported usage), and Claude
  usage from each message once, replaced by the attempt's `result` with
  `total_cost_usd` (a session total) and the model's context window.
- `testedVersionRange`: exact version ranges validated by the live smoke.
  Other versions may work but need a smoke run before expanding this range.

| Kind | Tested range | Headless output | Resume |
| --- | --- | --- | --- |
| `claude` | `=2.1.327 \|\| =2.1.332` | `-p --verbose --output-format stream-json` | `--resume <id>` |
| `codex` | `=0.171.0 \|\| =0.173.0` | `exec --json -o <file>` | `exec resume <id> --json -o <file>` |
| `agy` | `=1.5.15 \|\| =1.5.18 \|\| =1.5.23` | `--output-format stream-json --input-format stream-json`, prompt on stdin (`buildCommand`: `-p <prompt>`) | `--conversation <id>` |

The prompt on stdin, per vendor:

- `codex`: `exec … -- -`; `-` makes Codex read the prompt from stdin, also on
  `exec resume <id>`.
- `claude`: no prompt argument; `-p` reads the prompt from stdin as text.
- `agy`: `--input-format stream-json` instead of `-p <prompt>`; stdin carries one
  line, `{"event":"user","message":{"content":"<prompt>"}}`. `-p` cannot be
  combined with stream-json input.

Codex also receives `-c check_for_update_on_startup=false`. Its recoverable error
items (for example config warnings) do not indicate a failed turn. An `error`
event, such as a lost connection, fails the turn only when no `turn.completed`
follows it; `turn.failed` always does. The final message of a failed turn is the
message of `turn.failed` or else the last `error`, also when the agent had sent
an interim message. Each `error` event shows in the activity. For multiple turns,
the last turn and latest completed agent message determine the result. Claude
uses its final `result` record; agy uses the last `result` event's
`status: SUCCESS` and `response` (the single record of the older
`--output-format json` is still accepted).

Success also requires a non-empty final message for every vendor: the host
acts on that message (plan, receipt, review), so an empty one is a failure.
Its final message file then says the response was empty and names any tools
the vendor denied in headless mode (Claude `permission_denials`, agy
`denied_actions`). Headless agents cannot ask for permission; allow the tools in
the agent's own settings, or write prompts that do not need them.

Unit tests use [sanitized CLI recordings](../cli/test/fixtures/adapters/README.md).
With all three CLIs installed and authenticated, opt into live tests from the
repository root:

```sh
FENRIR_LIVE_SMOKE=1 pnpm --dir cli exec vitest run test/adapters.test.ts
```

Each live test sends a one-line reply prompt, checks successful exit, session id,
at least one parsed activity and final message, then resumes that same session and checks the id is preserved.
It also verifies Codex's final message file. Live tests are skipped unless the
environment variable is set, and always skipped when `CI` is set. They print the
actual CLI versions and remove their temporary final message files; the vendor
CLIs retain their own session history for resume.

## Windows

fenrir runs on Windows with the same commands and state layout. Differences:

- Commands are looked up on `PATH` with `PATHEXT`. A `.exe` runs directly. Node
  cannot start a `.cmd` or `.bat` file without `cmd.exe`, and `cmd.exe` cannot
  pass multi-line prompts safely, so fenrir never uses it: an npm or pnpm shim
  (for example `codex.cmd` from `npm install -g @openai/codex`) runs as
  `node <its entry script>`, and a configured `.js`, `.cjs` or `.mjs` file runs
  with the current Node. Any other batch file is an error; point
  `agents.<kind>.command` at the CLI's `.exe` or `.js` entry instead.
- Agent and monitor processes start without a console window.
- Windows refuses to replace a file another process is reading. State reads
  and atomic replaces retry `EPERM`, `EACCES` and `EBUSY` for up to 5 seconds,
  so a polling `watch` or `status` cannot fail a monitor's state write.
- Windows has no signals. An agent that is killed exits with a numeric code
  (usually `1`) instead of `exit_code: null`.
- The prompt (role instructions plus task card) goes to the agent on stdin, so
  Windows' 32,767-character command-line limit does not apply to it.
- The repository's `.gitattributes` keeps text files LF in every checkout,
  including with `core.autocrlf=true`.

### Codex's sandbox on Windows

Codex has two Windows sandboxes. Both keep the role inside the limits chosen
with `--sandbox`; other platforms ignore the setting. Give a worker the
`elevated` one, so that it can test what it writes:

```yaml
worker:
  packet: worker
  kind: codex
  launch_args: [--sandbox, workspace-write, -c, 'windows.sandbox="elevated"']
```

**`elevated`** runs commands as a separate Windows user. Test runners, builds
and tests that start processes work.

- It needs one setup with administrator approval. Start `codex` once in a
  terminal and accept its sandbox setup; `fenrir doctor` warns until then. Each
  [home](#homes-an-account-per-role) needs its own setup: start `codex` with
  `CODEX_HOME` set to it.
- Codex can need the setup again, for example when a proxy port in the
  environment changes and the role has no network access. `codex exec` cannot
  ask for the approval: every command then fails with
  `orchestrator_helper_exit_nonzero`, and `sandbox.<date>.log` in
  `~/.codex/.sandbox` gives the reason after `sandbox setup required`. Start
  `codex` in a terminal with the same environment and accept the setup.
- Programs and settings that only your own account may read are not available.
  A tool installed in your user profile can fail with `Access is denied`.

**`unelevated`** needs no setup, but blocks the named pipes through which Node
reads the output of a process it starts. Anything that does so fails with
`spawn EPERM`: Vitest's default pool, esbuild, tests that call `git`. Use it
where the setup is not possible. Vitest then still runs tests that start no
process, in threads:

```sh
pnpm exec vitest run --pool=threads <test files>
```

In both, the worker cannot write the Git index of its worktree, which lies in
the main checkout's `.git`. It deletes files directly instead of with `git rm`;
the host commits.

## Development checks

From the repository root, run `pnpm lint`, `pnpm type-check`, `pnpm build` and
the affected tests. CI runs the full suite with `pnpm test` alongside the
other checks on Node 22, on Ubuntu and Windows, for every PR and push to main.
For scoped tests, use `pnpm --dir cli exec vitest run test/config.test.ts`.

CI splits the test files over several machines per system, each with its own
job. To run the files of one job, take the shard from the job's name:
`pnpm test --shard=2/4`. Do not put `--` before the option: Vitest would then
ignore it and run every file. Vitest assigns the files by a hash of their path,
not by duration, so a new or renamed file can move others to another shard.

`pnpm test` may take 12 minutes, on CI and locally; in CI, this limit applies to
each shard. A run that reaches it
is stopped with everything it started and fails. Before that it prints the test
files that were still open, with their running tests when these are known: look
for the cause of a hang there. If no file was open, Vitest itself did not start
or did not exit. On a computer that needs more time, set `TEST_RUN_LIMIT_MS` to
the limit in milliseconds. Scoped tests started with `vitest run` have no such
limit.

To check that the suite also passes on a busy machine, run it beside one busy
process per logical processor:

```bash
pnpm --dir cli exec vitest run --config vitest.busy.config.ts
```

This makes the computer slow until the suite ends; each busy process stops by
itself after four minutes at the latest. Add `--mode idle` for the same run
without the load, to compare durations. CI does not run either.
