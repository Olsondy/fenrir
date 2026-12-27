# ADR 0018: A drafted worker has full access, whatever its agent

- Status: accepted
- Date: 2026-12-27
- Amends: [ADR 0016](0016-codex-worker-full-access.md) (the default covers every worker, not only Codex)

## Context

ADR 0016 gave the Codex worker full access. Workers of the other vendors were drafted without launch arguments, and that combination had not been tried with real agents. In a trial on Windows:

- A Claude Code worker could not write a file or run a test. Headless, nobody can approve its requests. `fenrir setup` drafts this worker for everyone without Codex.
- An agy worker could not run tests. fenrir told every agy agent that it cannot run shell commands. That is true of a reviewer without permissions, but not of a worker started with `--dangerously-skip-permissions`.

The second rule was tied to the agent's kind, although what an agent may do depends on how its role starts it.

## Decision

- **`fenrir setup` drafts every worker with its vendor's full access flag:** `--dangerously-bypass-approvals-and-sandbox` for Codex, `--dangerously-skip-permissions` for Claude Code and agy. The draft says so in a comment.
- **Only the worker.** A plan partner or reviewer gets no such flag, and Codex in these roles keeps `--sandbox read-only`. The managed host still refuses such flags ([ADR 0009](0009-managed-host.md)).
- **What an agent is told about its limits follows its role's `launch_args`,** not its kind.
- **`fenrir doctor` warns** about a Claude Code or agy worker whose `launch_args` give it no permissions. Existing configurations stay as they are.

## Consequences

- Any supported agent can be the worker without further setup.
- What ADR 0016 says about the risk now holds for every worker: only instructions keep it inside its worktree.
- Permissions that a user grants in the vendor's own settings are not visible to fenrir. An agy agent with such permissions is still told that it cannot run commands, and `doctor` can warn without need.

## Alternatives considered

- **Draft a list of allowed tools for Claude Code.** Rejected: the list has to name every command of the project, and a missing one stops the worker halfway.
- **Tie the limits to the role's name.** Rejected: a reviewer may have permissions too, and roles can have any name.
