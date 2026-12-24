# Task card <n>: <title>

Run: <run id> · Branch: <feature branch> · Plan: .fenrir/runs/<run id>/plan.md (summary below; you cannot read it)

## Goal
One paragraph: what this piece does and who calls it.

## Interface (fixed)
Exact signatures, types, CLI flags, file formats or endpoints. The worker implements these as written.

## Acceptance criteria
- Each one checkable by reading the diff or running a command.

## Change together
Every sibling place that must change in the same step: other callers, variants, docs, tests, config, examples.

## Files
- Yours: paths the worker may create or edit.
- Not yours: paths the host is editing or that must not change.

## Verification
Exact commands the worker must run before it hands over and report with their exit codes, for example the project's lint, type-check, scoped tests and build.

## Context
Neighbouring modules and tests to read first. Project rules that apply. For a card that follows another one: what the earlier cards add to the worktree, uncommitted, and that this card must not undo it.
