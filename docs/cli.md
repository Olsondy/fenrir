# fenrir CLI

The CLI scaffold requires Node 22+ and pnpm 10.18.0. Run from the repository root:

```sh
pnpm install --frozen-lockfile
pnpm build
node cli/dist/cli.js --help
```

The executable is `cli/dist/cli.js` (`node cli/dist/cli.js --help` also works).
The package is `@olsondy/fenrir` and installs the `fenrir` executable.
`dispatch`, `status`, `watch` and `doctor` are implemented. Help exits 0; usage and
configuration errors exit 1. Watch returns 2 for a failed agent and 3 for a timeout.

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
- Configuration validity and readable role instruction files inside the project.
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
  its auth and version checks `not checked`.
- `gh auth status`, which must succeed. Authentication probe stdout/stderr
  is discarded; reports contain only a bounded failure reason and repair steps.
- Every declared optional skill's project-relative `source`: either a readable
  file or a directory containing readable `SKILL.md`. Missing, unreadable or
  invalid sources report `warn` with `using built-in fallback` and the
  configured fallback instructions.

Status probes run without a shell, with stdin closed, a 10-second timeout and
a 1 MiB output limit. Adapter version probes also have a 10-second timeout.
Doctor does not validate launch arguments or prove that a future inference
request will succeed; authentication results reflect the status probe only.

## Dispatch and status

```sh
fenrir dispatch --role worker --branch feat/example --prompt-file task.txt --run example
fenrir status --run example
fenrir status --run example --json
fenrir dispatch --role worker --branch feat/example --prompt-file rework.txt --run example --resume <agent>
```

`dispatch` prints one generated agent name and exits after a detached monitor
has launched the configured command. The monitor survives the dispatch caller,
streams stdout and stderr to the agent log, records the session id when it
becomes available, and persists completion after the command closes. Stdin is
closed and commands run without a shell. Role instructions are read from the
main checkout and prepended to the task prompt; `--prompt-file` is relative to
the caller's directory. Relative executable paths resolve from the main checkout.
Only the role's configured `launch_args` are passed to the adapter.

Git identifies the main checkout even when invoked from a linked worktree.
Dispatch creates or reuses `<main checkout>/.worktree/<branch>` without
switching the main checkout's branch. A reused worktree must have the requested
branch checked out. Two running agents cannot share a worktree, including across
runs. Dependencies in new worktrees remain the host's responsibility.

`--run <id>` selects or creates a named run on dispatch. Without it, dispatch
reuses `.fenrir/current-run`, creating a generated run id on the first call.
Every dispatch updates this pointer. Status uses the same pointer; a missing
run is an error when explicitly selected. With no current run, status exits 0
and prints a message (JSON: `{"run":null,"agents":[]}`). Run and agent ids use
1–128 letters, digits, underscores or hyphens, starting with a letter or digit.

`--resume <agent>` requires a finished agent with a session id in the selected
run and the same role, kind and worktree branch. It calls the adapter's resume
builder, keeps the agent name and session id, appends to the existing log, and
replaces that agent's status and timestamps with the new attempt. Each attempt
gets a separate final message file. A changed role kind affects new agents;
it cannot resume a different vendor's session.

Run state is always stored under the main checkout:

```text
.fenrir/
  current-run
  runs/<run-id>/
    run.json
    logs/<agent>.log
    messages/<agent>-<attempt>.txt
```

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
the new attempt.

State writers serialize through `.fenrir/state.lock` and replace JSON files
atomically. `cli/src/run/store.ts` provides `projectPaths`, `currentRun`,
`readRun`, `withRunLock`, `writeRun` and `updateAgent` for command handlers.
Call `writeRun` while holding the lock; `updateAgent` acquires it internally.
If a writer is forcibly killed while holding the lock, later writes fail
after 10 seconds with instructions to remove the abandoned lock.

`runs.track: false` adds `.fenrir/` once to the common Git directory's
`info/exclude`, including when dispatch runs from a linked worktree.
`runs.track: true` leaves exclusions unchanged, allowing run artifacts to be
committed explicitly. Existing exclusions are not removed when changing config.
The normal repository ignore rules still apply, including any log exclusions.

Text status lists each agent's role, kind, status, elapsed time, exit code and
log path. JSON status returns `{ "run": "<run-id>", "agents": [...] }`, with
the persisted agent fields plus `elapsed` in seconds. Completed agents use
their end time, so elapsed does not keep increasing. Status does not require
configuration or vendor executables.

## Watch

```sh
fenrir watch
fenrir watch --run example --timeout 60
```

`watch` uses the selected run or `.fenrir/current-run`, including from a linked
worktree. It returns the first unreported completion immediately, or polls every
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

With no current run, or no running agents and no unreported completions, watch
prints a clear message and exits 0 immediately. An explicitly selected missing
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

## Configuration

Put configuration at `<project>/.agents/fenrir.yaml`. Paths in configuration are
project-relative; executable overrides may also be binary names on PATH.

```yaml
roles:
  worker:
    instructions: roles/worker.md
    kind: codex
    launch_args: [--sandbox, workspace-write]
  planner:
    instructions: roles/plan-partner.md
    kind: agy
  reviewer:
    instructions: roles/reviewer.md
    kind: codex
plan_partner: planner
review:
  role: reviewer
  max_cycles: 2
verification:
  type_check: pnpm type-check
  full: [pnpm lint, pnpm type-check, pnpm test, pnpm build]
runs:
  track: false
skills:
  optional:
    - name: task-splitter
      source: skills/task-splitter
      fallback: Split tasks using the built-in task card instructions.
agents:
  agy:
    command: gemini-wrapper
```

- `roles` must contain at least one named role. Each role requires a non-empty
  `instructions` path and a `kind` (`claude`, `codex` or `agy`). `launch_args` is
  an array of strings, defaults to `[]`, and is preserved verbatim. The loader
  does not add sandbox or permission arguments.
- `plan_partner` and `review.role` name existing roles. `review.max_cycles` must
  be an integer from 1 to 2, as specified for lite mode in ADR 0001.
- `verification` maps command names to non-empty shell command strings or
  non-empty arrays of command strings. It defaults to `{}`.
- `runs.track` defaults to `false`, including when `runs` is omitted.
- `skills.optional` defaults to `[]`. Every entry requires non-empty `name`,
  `source` and `fallback` strings. Skill discovery belongs to `doctor`.
- `agents` accepts `claude`, `codex` and `agy`, each with a non-empty `command`.
  Omitted agent entries default to a command equal to the kind's name. A command
  is an executable name or path, not a shell command with arguments.
- Unknown fields are rejected, except arbitrary role names and verification
  command names. Empty documents, duplicate YAML keys and invalid types fail.

The exported `@olsondy/fenrir/config` module provides `loadConfig(projectRoot?)`,
`configSchema`, `agentKindSchema`, `FenrirConfig`, `AgentKind` and `ConfigError`.
`loadConfig` defaults to the current directory, reads only that project's
`.agents/fenrir.yaml`, and returns the validated config with defaults applied.
Failures throw `ConfigError` with the config file path, failing field paths and
repair instructions; command handlers should print `error.message` to stderr
and return exit 1. The loader checks configuration structure and role references;
filesystem, binary and auth checks belong to `doctor`.

## Agent adapters

The exported `@olsondy/fenrir/adapters` module provides `getAdapter(kind, config?)`,
the individual `createClaudeAdapter`, `createCodexAdapter` and `createAgyAdapter`
factories, and the `Adapter`, `AdapterOptions` and `AdapterResult` types.
`getAdapter` reads the executable from `config.agents[kind].command`; without a
config it uses the kind's name. A factory also accepts an executable override.
Executable paths may contain spaces and may point to wrappers.

Every adapter exposes:

- `buildCommand(task, opts?)` and `buildResume(sessionId, prompt, opts?)`: return
  full argv arrays, including the executable. Spawn the first entry with the
  remaining entries as args, `shell: false`, and the worktree as `cwd`. Ignore or
  close stdin after spawning: Codex reads piped stdin even with a prompt arg.
- `opts.launchArgs`: config's `roles[role].launch_args`, copied verbatim. No
  sandbox or permission args are added. Codex args precede `exec` so global
  options such as `--sandbox workspace-write` also work with `exec resume`.
  Supply launch options in the syntax accepted by the CLI's top-level parser.
- `opts.outputFile`: required for Codex, which passes it to `-o` on both new and
  resumed runs. The caller chooses a unique path and creates its parent
  directory. Other adapters ignore this option.
- `parseSessionId(stream)`: accepts accumulated stdout and returns the first
  session id or `null`. For JSONL, incomplete trailing records are ignored;
  agy's JSON response supplies its id only when the response completes.
- `parseResult(exitCode, output)`: returns `{ ok, finalMessage }`. Parse the
  completed stdout; if a command fails without stdout, pass stderr to retain its
  diagnostic. Success requires exit 0 and a recognized terminal success record;
  null exit codes, missing terminal records and structured errors fail closed.
- `version()`: runs the configured executable with `--version` without a shell,
  returns its version string, and rejects missing binaries, failed probes or
  unrecognized version output. The probe times out after 10 seconds.
- `testedVersionRange`: exact version ranges validated by the live smoke.
  Other versions may work but need a smoke run before expanding this range.

| Kind | Tested range | Headless output | Resume |
| --- | --- | --- | --- |
| `claude` | `=2.1.332` | `-p --verbose --output-format stream-json` | `--resume <id>` |
| `codex` | `=0.171.0` | `exec --json -o <file>` | `exec resume <id> --json -o <file>` |
| `agy` | `=1.5.15 \|\| =1.5.18` | `-p <prompt> --output-format json` | `--conversation <id>` |

Codex also receives `-c check_for_update_on_startup=false`. Its recoverable error
items (for example config warnings) do not indicate a failed turn; terminal
`error` or `turn.failed` events do. For multiple turns, the last turn and latest
completed agent message determine the result. Claude uses its final `result`
record; agy uses `status: SUCCESS` and `response`.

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

Each live test sends a one-line reply prompt, checks successful exit, session id
and final message, then resumes that same session and checks the id is preserved.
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
- The prompt (role instructions plus task card) is a command-line argument, and
  Windows limits a command line to 32,767 characters. Keep task cards below
  that size.
- The repository's `.gitattributes` keeps text files LF in every checkout,
  including with `core.autocrlf=true`.

## Development checks

From the repository root, run `pnpm lint`, `pnpm type-check`, `pnpm test` and
`pnpm build`. CI runs these checks on Node 22, on Ubuntu and Windows, for every
PR and push to main.
For scoped tests, use `pnpm --dir cli exec vitest run test/config.test.ts`.
