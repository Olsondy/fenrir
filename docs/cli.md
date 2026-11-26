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

## Development checks

From the repository root, run `pnpm lint`, `pnpm type-check`, `pnpm test` and
`pnpm build`. CI runs these checks on Node 22 for every PR and push to main.
For scoped tests, use `pnpm --dir cli exec vitest run test/config.test.ts`.
