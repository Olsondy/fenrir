# Development

For contributors: building the CLI from a clone, its internals and the checks.
The [CLI guide](cli.md) is for users.

## Build from a clone

Requires Node 22+ and pnpm 10.18.0. From the repository root:

```sh
pnpm install --frozen-lockfile
pnpm build
npm install -g ./cli    # puts this build on PATH as `fenrir`
```

Without the last step, run `node cli/dist/cli.js`. `fenrir setup` and
`./install.sh` install the skills from the clone.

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

## Release

1. Set `version` in `cli/package.json` in a pull request and merge it once CI passes.
2. Tag the merge commit on main and push the tag:

   ```sh
   git tag -a v1.2.3 -m v1.2.3 origin/main
   git push origin v1.2.3
   ```

The [release workflow](../.github/workflows/release.yml) checks that the tag is on
main and matches the version, publishes `@olsondy/fenrir` to npm and creates the
GitHub release. It has no npm token: the package's settings on npmjs.com name
`release.yml` in this repository as trusted publisher, with `npm publish` allowed.

## Website

`site/` is <https://olsondy.github.io/fenrir/>: static files without a build step.
Open `site/index.html` in a browser to see a change. The
[website workflow](../.github/workflows/pages.yml) publishes the directory when a
change to it reaches main. It needs the repository's Pages source to be "GitHub
Actions".

Every text is in the page twice, in English (`l-en`) and Chinese (`l-zh`).

The Chinese font contains only the characters the page uses; others show in a
system font. After changing Chinese text, build it again from
`LXGWWenKai-Medium.ttf` of the [LXGW WenKai release](https://github.com/lxgw/LxgwWenKai/releases),
with `pip install fonttools brotli`:

```sh
cat site/index.html site/main.js > page.txt
pyftsubset LXGWWenKai-Medium.ttf --text-file=page.txt --flavor=woff2 \
  --output-file=site/fonts/lxgw-wenkai.woff2
rm page.txt
```

## Run state and locks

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

## Board HTTP API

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

## Configuration module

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
