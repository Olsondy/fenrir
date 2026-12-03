# Requirement

Make `cli/test/dispatch.test.ts` reliable under machine load, so a full `pnpm test` run fails only when fenrir is actually broken.

In the user's words (from the project handoff): "dispatch tests are unstable on this machine. Load is often 14-54, and `cli/test/dispatch.test.ts` randomly has 1-9 tests time out (vitest default 5 s). This is left over from tickets #5/#6; GitHub CI passed every time. Until it is fixed, the full suite is judged by CI and only scoped tests run locally."

## Evidence collected so far

- macOS developer machine under high load: 1-9 tests in `cli/test/dispatch.test.ts` time out at the vitest default 5 s; which tests fail varies between runs.
- GitHub Actions `ubuntu-latest`, PR #16 first run: `recovers stale running state when both the fake agent and monitor disappear` failed: `fenrir watch --timeout 4` exited 3 (timeout) where the test expects 2 (failed agent reported); the following `afterEach` hook then hit its 10 s hook timeout. The rerun on the same code passed.
- Windows 11 developer machine, full suite: `serializes concurrent dispatches and completions without losing agents` failed once out of several full runs and passed 3/3 in isolation.
- PR #16 added `cli/vitest.config.ts`, which raises test and hook timeouts on Windows only.

## Read first

- `AGENTS.md` (project rules and verification commands)
- `docs/cli.md` (dispatch, status, watch behavior, including the timing rules for stale-agent recovery)
- `docs/decisions/0001-headless-multi-vendor-lite-mode.md`
- `cli/test/dispatch.test.ts`, `cli/test/fixtures/fake-agent.cjs`, `cli/vitest.config.ts`
- `cli/src/commands/dispatch.ts`, `cli/src/commands/watch.ts`, `cli/src/run/worker.ts`, `cli/src/run/store.ts`

The worktree has dependencies installed. You may run read-only commands, including `pnpm --dir cli exec vitest run test/dispatch.test.ts`, to gather evidence.

## Constraints

- The fix must not weaken what the tests prove about fenrir's behavior; if a test's assertion or timing budget changes, say what it still proves.
- If the root cause is in fenrir itself rather than in the tests, say so with evidence; product fixes are in scope.
- Tests must keep passing on ubuntu-latest and windows-latest CI and on macOS.
- No new dependencies unless clearly justified.

## Output

Follow your role instructions: your final message is the plan in the format given there.
