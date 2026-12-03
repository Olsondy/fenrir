# Review: fix/dispatch-test-flakiness, cycle 2

Base branch: `main`. Worktree: this directory, branch `fix/dispatch-test-flakiness`, 5 commits.

## You cannot run commands

Headless mode denies shell commands here. The host prepared, from the committed branch (working tree clean, `git status --short` empty):

- `.fenrir-review/commits.txt`: `git log main..HEAD`
- `.fenrir-review/cycle-2.diff`: `git diff main...HEAD` (the whole change under review)
- `.fenrir-review/cycle-2-fixes.diff`: only the fixes made after cycle 1 (`git diff 0c60250..HEAD`)
- `.fenrir-review/cycle-1-review.md`: the cycle 1 review with the host disposition of every finding

`.fenrir-review/` is git-ignored review input, not part of the change. Read the diff, then any repository files you need for context. Under `## Verification`, report "not run: headless mode denies commands" and review the host's results below instead.

## Plan summary

Goal: `pnpm test` fails only when fenrir is broken, also on a loaded machine; tests keep proving the same behavior.

Changes in scope:
1. Product: the monitor's first state write carries `pid`, `monitor_pid` and any `session_id` together (`cli/src/run/worker.ts`); `atomicWrite` removes its temp file only on failure (`cli/src/run/store.ts`).
2. Product: an empty final message is never success for any adapter; the final message names tools the vendor denied in headless mode (`cli/src/adapters/*`), with a cross-adapter guard test.
3. Tests: one time budget in `cli/test/helpers/timing.ts` used by vitest on every platform; all waits derived from it; guard `cli/test/timing.test.ts` rejects literal waits; stale-recovery test passes through the state lock before killing the monitor; `afterEach` waits only for live monitors and kills only still-running agents; lock-contention test releases the lock after `watch()` returns instead of a 600 ms wall-clock bound; "reports within five seconds" becomes ten seconds under a 15 s watch timeout; fake agent gate fallback 8 s → 60 s.
4. Docs and rules: cross-vendor review becomes the recommended default, not a requirement (`skills/fenrir/SKILL.md`, `roles/reviewer.md`, `fenrir.example.yaml`); `docs/cli.md` documents the empty-reply rule; `AGENTS.md` points to `helpers/timing.ts`.

Acceptance criteria: no assertion about fenrir behavior is weakened beyond the two bounds named above; latency/deadline behavior is still proven; the timing guard fails on a literal wait; empty replies fail with a diagnostic for claude, codex and agy; tests work on Linux, macOS and Windows.

Out of scope (tracked): splitting the state lock (#17); passing a saturated-CPU run, which needs fewer processes per test (#18).

## Host verification (Windows 11, Node 22.20, on this branch's content)

- `pnpm lint`, `pnpm type-check`, `pnpm build`, `git diff --check`: pass.
- `pnpm test`: 5 consecutive full runs, each 141 passed, 6 skipped.
- Stale-recovery test: 30 consecutive isolated runs passed.
- Timing guard: reintroducing `timeout: 15_000` in `cli.test.ts` failed with `cli.test.ts:11 uses a literal wait; derive waits from test/helpers/timing.ts`; restored.
- Saturated CPU (16 busy loops on 16 cores): not met; the heaviest dispatch test exceeded 30 s (#18).

## Output

Follow your role instructions: the first line is `VERDICT: passed` or `VERDICT: needs_changes`, then the sections. Review for correctness bugs, weakened assertions, missing sibling changes, cross-platform problems, and project-rule violations (`AGENTS.md`).

## Cycle 2

This is cycle 2 of at most 2. First check every cycle 1 finding in `.fenrir-review/cycle-1-review.md` against the code and report each as fixed or open under `## Previous findings`. Then review the whole diff again for anything new. Host verification after the fixes: lint, type-check and `git diff --check` pass; full `pnpm test` twice, 147 passed, 6 skipped each; the extended timing guard fails on a reintroduced `}, 60_000);` and passes on the tree.
