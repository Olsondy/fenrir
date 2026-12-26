# ADR 0004: The new runtime is lite mode and the board; no full mode

- Status: accepted; "read-only view" amended by [ADR 0007](0007-board-role-model-config.md) (a role's model may be set); splitting amended by [ADR 0014](0014-sub-tickets.md) (one host may run sub-tickets in parallel)
- Date: 2026-12-08
- Amends: [ADR 0001](0001-headless-multi-vendor-lite-mode.md) (two modes, delivery), [ADR 0002](0002-observable-workflow-board.md) (full mode reusing the board)

## Context

ADR 0001 planned two modes on the new runtime: **lite**, which shipped, and **full**, the first version's ticket workflow with parallel role agents and a host that only dispatches. Full mode was to be the next work after the lite MVP.

Since then:

- Self-hosted agent platforms with a server, a database, a web workspace and per-role agents in containers already cover the full-mode shape: parallel roles, ticket queues and orchestration. Rebuilding that as a single-person project would trade fenrir's lack of infrastructure for a weaker copy of those platforms.
- What those platforms do not offer is what fenrir already has: it runs on the agent CLIs the user is already logged into, needs no server or database, and makes cross-vendor work the default (independent plans from two vendors, review by a vendor other than the author).
- The gap the user actually hit was visibility: which pieces of work exist, which are done, and what agents are doing. `fenrir board` (ADR 0002) closes it for both lite runs and GitHub tickets, including tickets written without any fenrir or `dev-sop` convention.

## Decision

- The new runtime is **lite mode plus `fenrir board`**. Full mode is not built on it.
- A requirement too large for one lite run is split into lite-sized requirements, or run with the first-version ticket workflow (`skills/dev-sop-herdr`, frozen as before). The host says which in the plan and the user chooses.
- `fenrir board` stays a local, read-only view with no server beyond `node:http` and no database. It shows GitHub specs and tickets however they were written; it does not grow into a work queue or dispatcher.
- Work on the runtime goes to what lite and the board need: reliable agent runs, the board's views and export, and adapters keeping up with vendor CLIs.

## Consequences

- No host-only-dispatch mode: on large requirements the host's context still grows, which is why splitting is the first answer.
- ADR 0001's delivery note ("later work, starting with full mode") and ADR 0002's "full mode can reuse it" no longer apply. The board's ticket view is the part of full mode that remains, as a read-only view.
- Reopening full mode needs a new ADR that says what changed.

## Alternatives considered

- **Build full mode as planned.** Rejected: it competes on scale with platforms built for it, and its cost (parallel agents, dispatch state, recovery) lands on the part of fenrir with the least advantage.
- **Drop the web board and keep `fenrir status` in the terminal.** Rejected: the board is what makes work visible at a glance, and it stays light (one command, one self-contained page, loopback only).
