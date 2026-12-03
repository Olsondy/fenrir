# Task card 1: coherent test time budgets and race-free dispatch tests

Run: dispatch-flaky · Branch: fix/dispatch-test-flakiness · Plan: .fenrir/runs/dispatch-flaky/plan.md (summary below; you cannot read it)

## Goal

`pnpm test` must fail only when fenrir is broken, also on a loaded machine (macOS load 14–54, Windows, GitHub ubuntu and windows runners). Today `cli/test/dispatch.test.ts` fails intermittently for three verified reasons:

1. The stale-recovery test (`recovers stale running state when both the fake agent and monitor disappear`) polls `run.json` without the state lock, sees `session_id` right after the monitor's rename, and `SIGKILL`s the monitor before its `withRunLock` `finally` removes `.fenrir/state.lock`. The orphaned lock makes `watch --timeout 4` exit 3, and `afterEach` then waits 10 s for the dead monitor and hits the 10 s hook timeout.
2. Time budgets are tighter than the work and incoherent: idle tests take 1.8–3.6 s against vitest's 5 s default; `waitFor` (10 s) and `cli()` (15 s) outlive the test timeout, so slow runs fail with "Test timed out" instead of the helper's diagnostic. `fixtures/fake-agent.cjs` opens its own gate after 8 s, so gated tests can lose their running agent under load.
3. The lock-contention test asserts `watch()` returns within 600 ms, but that span includes `projectPaths` (two git processes).

The host already fixed the product side in commit `f5b07b2` (read it): the monitor's first state write now carries `pid`, `monitor_pid` and any `session_id` together.

## Interface (fixed)

New `cli/test/helpers/timing.ts`:

```ts
/** Budget for one test or hook; every wait inside a test derives from it. */
export const testTimeoutMs = 30_000;
export const hookTimeoutMs = 30_000;
/** A wait strictly below the test budget: `within(0.5)` is 15 000 ms. Throws unless 0 < fraction < 1. */
export function within(fraction: number): number;
/** Same, in whole seconds as a string, for `fenrir watch --timeout`. */
export function withinSeconds(fraction: number): string;
```

`cli/vitest.config.ts` sets `testTimeout: testTimeoutMs` and `hookTimeout: hookTimeoutMs` on every platform. Remove the Windows-only branch; keep one short comment on why the budget is above vitest's default (each dispatch test starts Node, tsx, a detached monitor and a fake agent).

## Acceptance criteria

- `helpers/timing.ts` exists as above; `vitest.config.ts` uses it with no platform branch.
- `dispatch.test.ts`:
  - `waitFor`'s deadline and `cli()`'s exec timeout come from `within(...)`; `waitFor` < `cli()` < test budget.
  - Every `watch --timeout` that only bounds a test (not a latency claim) uses `withinSeconds(...)`.
  - Stale recovery: before killing the monitor, `await withRunLock(root, async () => {})` so the kill cannot land inside a state write. The test still asserts exit 2, `status: "failed"`, `exit_code: null`, the diagnostic final message and `ended_at`.
  - `afterEach`: after `SIGTERM` to a running agent, wait for completion only while its `monitor_pid` is alive, at most `within(0.2)`; then `SIGKILL` any surviving monitor and agent. Never wait for a dead monitor. Keep the retrying `rm` of the temp root.
  - Lock contention (`honors the watch deadline under lock contention`, all three scenarios): the lock holder releases the lock only after `watch()` has returned (plus a fallback timer from `within(...)` so the test never hangs). Assert `code === 3`, the "Timed out" message, `released === false` when `watch()` returns, and `reported_at === null`; keep the existing follow-up checks. Remove the `< 600` wall-clock assertion. A regression where `watch()` waits for the lock must still fail the test.
  - "watches from a restarted host … reports within five seconds": `watch --timeout 15`, bound `< 10_000`, title says ten seconds. Everything else in that test unchanged.
  - In the `detaches, streams logs and session ids …` test (or a new focused test), once `session_id` is visible, assert `pid` and `monitor_pid` are both positive in that same record.
  - No other assertion is weakened or removed.
- `fixtures/fake-agent.cjs`: gate fallback 8 000 → 60 000 ms.
- `cli.test.ts`, `doctor.test.ts`, `skills.test.ts`: their subprocess `timeout:` values come from `within(...)`.
- New `cli/test/timing.test.ts` (the guard): reads every `cli/test/*.test.ts` and fails if any contains a numeric literal in a `timeout:` option or a `Date.now() + <number>` deadline, with the message `<file>:<line> uses a literal wait; derive waits from test/helpers/timing.ts`. It must pass on the final tree and fail if you put `timeout: 15_000` back (check this by hand and say so in the receipt; do not leave it in).
- `pnpm lint` and `pnpm type-check` pass.

## Change together

- All four test files listed above, the fixture and `vitest.config.ts` in one change.
- `test/helpers/platform.ts` stays as is.

## Files

- Yours: `cli/test/**`, `cli/vitest.config.ts`.
- Not yours (the host edits them in parallel; do not touch): `cli/src/**`, `docs/**`, `skills/**`, `AGENTS.md`, `cli/test/adapters.test.ts`.

## Verification you may run

From the worktree root (dependencies are installed):

- `pnpm lint`, `pnpm type-check`
- `pnpm --dir cli exec vitest run test/dispatch.test.ts test/timing.test.ts`
- `pnpm test`

Tests create temp directories under the system temp dir and spawn Node and git. If your sandbox blocks that, report the command as "not run" with the error; the host runs it.

## Context

- Read first: `AGENTS.md`, `docs/cli.md` (watch, dispatch, state lock contract), `cli/test/dispatch.test.ts`, `cli/test/fixtures/fake-agent.cjs`, `cli/src/run/store.ts` (`withRunLock`), `cli/src/run/worker.ts`, `cli/src/commands/watch.ts`.
- Project rules: Biome formatting (`pnpm --dir cli exec biome check --write .` is allowed), English comments, no new dependencies, tests must pass on Linux, macOS and Windows (`test/helpers/platform.ts` has the platform helpers).
