# Task card <n>: <title>

Run: <run id> · Branch: <feature branch>

## Goal
One paragraph: what this piece does and who calls it.

## Interface (fixed)
Exact signatures, types, CLI flags, file formats or endpoints. The worker implements these as written.

## Acceptance criteria
- State what counts as done in terms you can check in the diff or with a command.

## Failure and recovery
- State what happens on failure, interruption and restart, empty or missing values, and a repeated action. Say which cases do not apply.

## Out of scope
- List what this card does not change.

## Change together
Every sibling place that must change in the same step: other callers, variants, docs, tests, config, examples.

## Files
- Yours: paths the worker may create or edit.
- Not yours: paths the host or another sub-ticket is editing, or that must not change.

## Verification
List the affected tests and their exact commands, type-check, lint, and the build if the change can break it. Give a reason if the change affects the full suite and requires it. Omit any command covered by another listed command. The worker reports each command with its exit code.

## Context
Neighbouring modules and tests to read first. Project rules that apply. For a sub-ticket: what the merged ones have added that this card builds on, and which others are being built at the same time, with the interface to them.
