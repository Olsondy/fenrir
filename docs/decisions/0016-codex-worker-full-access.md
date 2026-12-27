# ADR 0016: A drafted Codex worker runs without a sandbox

- Status: accepted; amended by [ADR 0018](0018-worker-access-by-role.md) (the default covers every worker)
- Date: 2026-12-27
- Amends: [ADR 0001](0001-headless-multi-vendor-lite-mode.md) (the worker's sandbox, no default that bypasses one), [ADR 0006](0006-project-config-in-fenrir-dir.md) (what `fenrir setup` drafts)

## Context

fenrir is meant to stay light: install it, run `fenrir setup`, and let an agent work. Codex's sandbox stood in the way of that:

- On Windows, the sandbox in which a worker can run tests needs a setup with administrator approval, once for each Codex home. A headless worker cannot ask for it. Without it, the worker's commands fail after the run has started.
- The Windows sandbox that needs no setup blocks most test runners and builds.
- Codex can ask for the setup again later, for example after a proxy port changes.

Other tools that start coding agents give them full access by default. The user can watch the worker on the board.

## Decision

- **`fenrir setup` drafts a Codex worker with `--dangerously-bypass-approvals-and-sandbox`,** on every system. The flag stands in the project's configuration, where the user sees it before confirming and can change it.
- **Only the worker.** Codex as plan partner or reviewer keeps `--sandbox read-only`, which needs no setup.
- **Not the managed host.** It still refuses flags that bypass its permission system ([ADR 0009](0009-managed-host.md)).
- **Existing configurations stay as they are.** fenrir adds no flag when it starts an agent; it passes `launch_args` on unchanged.
- **The worker's rules stay.** Its packet still forbids editing outside the worktree, installing dependencies, committing and pushing.

## Consequences

- A Codex worker runs tests and builds without any setup, and a second Codex home needs no sandbox setup either.
- Only instructions keep the worker inside its worktree. It has the rights of the user who starts fenrir: it can change or delete any of their files, read their credentials and use the network. A worktree is a separate checkout, not a sandbox.
- Whoever wants the limit sets `--sandbox workspace-write` in `launch_args`, on Windows with the `elevated` sandbox. `fenrir doctor` keeps checking that choice.

## Alternatives considered

- **Keep the sandbox and have `setup` install it.** Rejected: the administrator approval remains, for each home, and is not possible on every computer.
- **Fall back to the Windows sandbox without a setup.** Rejected: the worker could not test what it writes, which causes more send-backs.
- **Bypass only on Windows.** Rejected: one default is easier to explain, and the network limit of the sandbox gets in the way on other systems too.
