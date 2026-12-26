# ADR 0015: Agent team presets

- Status: deferred
- Date: 2026-12-27
- Issue: [#52](https://github.com/Olsondy/fenrir/issues/52) (with #53 to #56, on hold)

## Context

A project has one configuration, and with it one agent team: the roles, plus `plan_partner` and `review.role`, which say who writes the second plan and who reviews. The idea of 2026-12-11, then called workspaces, was to keep several named teams in a project, each in a file of its own, and to bind every run to one of them. The board would show, create and edit them.

Since then the one team has become easy to adjust:

- each role has its own vendor, model, reasoning effort and account ([ADR 0011](0011-account-per-role.md));
- the board changes the model, effort and account of a role with a click ([ADR 0007](0007-board-role-model-config.md));
- the levels `lite` and `full` fit the process to the requirement ([ADR 0012](0012-lite-and-full.md)).

Presets would still add:

- changing the whole team in one step, vendors included;
- a cheaper team for small requirements and a stronger one for large ones, without editing the configuration in between;
- different teams for runs that are open at the same time, which share one configuration today;
- one committed configuration for computers that have different agent CLIs.

## Decision

Agent team presets are not built for now. The need for them has not shown up in use, and the original design changes the configuration format, the run records, the board, the skill and the setup migration. That is a lot of weight for a tool that is meant to stay light.

Reconsider when one of these holds:

- people keep changing the whole set of roles back and forth between requirements;
- runs that are open at the same time need different teams;
- a shared configuration has to work on computers with different agent CLIs.

Then start from the smallest version:

- named teams in `.fenrir/config.yaml`, each with its roles, plan partner and reviewer. A configuration without teams works as today;
- `--team <name>` when a run starts, also for `fenrir host start`. The run keeps its team until it ends, and its record names it;
- the board shows the team of a run. It has no editor for teams.

The name is "team". "Workspace" suggests several repositories or directories, which this is not about.

## Consequences

- A project keeps one team. Another vendor for a role means editing `.fenrir/config.yaml`.
- The issues stay open with the label `hold`. They describe the original, larger design; rewrite them before any work starts.

## Alternatives considered

- **Build the original design.** Rejected: it predates managed hosts, accounts, effort, sub-tickets and the board's Settings panel, and its editor would move fenrir toward a client application.
- **Drop the idea without a record.** Rejected: the question would come up again, and the reasons would be lost.
