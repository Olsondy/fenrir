# ADR 0003: The project decides whether `.fenrir/` is committed

- Status: accepted
- Date: 2026-12-04
- Amends: [ADR 0001](0001-headless-multi-vendor-lite-mode.md) (run directory), [ADR 0002](0002-observable-workflow-board.md) (event log tracking)

## Context

ADR 0001 gave fenrir a `runs.track` switch. With `false` (the default), dispatch added `.fenrir/` to `.git/info/exclude`; with `true`, the host copied the run directory into the feature branch and committed it there. ADR 0002 added a `.gitignore` inside each run directory so the event log stayed untracked in both modes.

Using `true` on fenrir's own repository showed the cost of fenrir deciding what Git tracks:

- After the feature PR merged, the main checkout could not fast-forward: the committed run files collided with the untracked originals at the same paths.
- The copied files needed local paths replaced by hand before every commit (#21).
- The tool wrote ignore rules into a repository it serves, which is the project owner's call.

`.fenrir/` is fenrir's working state in a project, comparable to the directory an editor or another agent CLI keeps in it. fenrir always reads the main checkout's copy, so whether that directory is also committed does not change how runs work.

## Decision

- fenrir writes no Git ignore rules: no `info/exclude` entry, no `.gitignore` in run directories.
- The `runs` config section is removed. A config that still has it fails with instructions to delete it.
- The host never commits `.fenrir/` on the user's behalf; the skill no longer copies run directories into feature branches. The PR description carries the plan summary, adoption record, review record and verification.
- Whether `.fenrir/` is committed is the project's choice, made in its own `.gitignore`. `docs/cli.md` states what the directory holds (local paths, agent output, commands) so the owner can decide.
- Deleting `.fenrir/` deletes run state; the docs and the skill say not to.

## Consequences

- No merge-time collisions and no path scrubbing from fenrir's side; #21 is no longer the tool's work.
- A project that commits `.fenrir/` sees `run.json`, `events.jsonl` and logs change while runs are active, and publishes their content. That is the owner's trade-off.
- Existing configs with `runs:` must drop that section.
- Run records already committed in a repository stay as they are; nothing deletes them.
