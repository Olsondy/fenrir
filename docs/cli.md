# fenrir CLI

The CLI scaffold requires Node 22+ and pnpm 10.18.0. Run from the repository root:

```sh
pnpm install --frozen-lockfile
pnpm build
node cli/dist/cli.js --help
```

The executable is `cli/dist/cli.js` (`node cli/dist/cli.js --help` also works).
The package is `@olsondy/fenrir` and installs the `fenrir` executable. Currently
`dispatch`, `watch`, `status` and `doctor` are stubs: they print `not implemented`
to stderr and exit 1. Help exits 0; invalid arguments exit 1.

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

## Development checks

From the repository root, run `pnpm lint`, `pnpm type-check`, `pnpm test` and
`pnpm build`. CI runs these checks on Node 22 for every PR and push to main.
For scoped tests, use `pnpm --dir cli exec vitest run test/config.test.ts`.
