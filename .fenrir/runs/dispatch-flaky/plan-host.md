# Host plan: reliable dispatch tests under load

Written by the host (Claude) before reading the partner plan.

## Goal

`pnpm test` fails only when fenrir is broken, not because the machine is busy. The tests keep proving the same product behavior, including the latency claims.

## Findings

- Idle timings on Windows 11 (`vitest --reporter=verbose`, dispatch file alone): the slowest tests take 1.8–3.6 s against vitest's default 5 s test timeout, so 35–70 % of the budget is spent with no load at all. Every dispatch test boots 2–4 Node processes: the CLI subprocess through tsx (~360 ms idle; ~250 ms from built JS, 70 ms for bare `node -e 0`), the monitor forked through tsx, the fake agent, plus `git worktree add`. Under load each of these stretches, so the 5 s budget is crossed in whichever tests happen to run during a load spike; this matches "1–9 tests, varying" on macOS.
- The budgets inside the file are incoherent with the test timeout: `waitFor` waits up to 10 s and `cli()` up to 15 s, both longer than the 5 s test timeout. When a run is slow, vitest kills the test with "Test timed out in 5000ms" before the helper can throw its diagnostic (which includes the agent record), so failures carry no information.
- `recovers stale running state …` bounds `fenrir watch` with `--timeout 4`. That bound includes nothing about product latency (the assertion is on the exit code and event), but under load CLI startup plus lock waits can consume it, giving exit 3 as seen on ubuntu CI.
- Product latency claims in the file are separate and stay: watch reports within 5 s after the gate opens; under lock contention an in-process `watch` with a 0.1 s / 0 s timeout returns within 600 ms.
- No evidence of a product bug in the failures collected so far. One residual risk: on Linux `process.kill(pid, 0)` succeeds for an unreaped zombie, so stale recovery depends on the orphan being reaped (normally immediate by PID 1). Not addressed here unless the larger bound still fails.

## Approach

Make the time budget one explicit, shared value and derive every internal wait from it, so slow runs either pass or fail with a diagnostic. Do not touch latency assertions. Do not change product code.

## Interfaces

- New `cli/test/helpers/timing.ts`:
  - `export const testTimeoutMs = 30_000` and `export const hookTimeoutMs = 30_000`.
  - `export function within(fraction: number): number` returning a wait strictly below `testTimeoutMs` (e.g. `within(0.5)` → 15 000).
- `cli/vitest.config.ts` uses `testTimeoutMs` / `hookTimeoutMs` on every platform (replaces the Windows-only special case from PR #16).

## Changes

- `cli/test/helpers/timing.ts`: new, as above.
- `cli/vitest.config.ts`: import the constants; drop the platform branch and its comment, replace with one comment on why the budget is above vitest's default.
- `cli/test/dispatch.test.ts`: `waitFor` deadline → `within(0.5)`; `cli()` exec timeout → `within(0.8)`; stale-recovery `watch --timeout 4` → a bound derived from the budget (seconds), keeping the exit-code and event assertions. Latency assertions (`< 5000`, `< 600`, `released === false`) unchanged.
- `cli/test/doctor.test.ts` and `cli/test/cli.test.ts` / `skills.test.ts`: their `execFile` timeouts (15 s / 10 s) → `within(...)` so the same rule holds file-wide.
- Guard (correction becomes a guard): a test in `cli/test/skills.test.ts` or a new `cli/test/timing.test.ts` that scans `cli/test/*.test.ts` for numeric literal `timeout:` / deadline values ≥ 1000 ms outside `helpers/timing.ts` and fails with "derive waits from test/helpers/timing.ts". Latency assertions use `toBeLessThan`, not `timeout:`, so they are not caught.
- `AGENTS.md` Verification: one line that test waits derive from `cli/test/helpers/timing.ts`.

## Split of work

- Worker (codex, task card): all of the above except `AGENTS.md`.
- Host: `AGENTS.md` line, verification, commits, PR.

## Acceptance criteria

- Full `pnpm test` passes 5 consecutive runs on Windows locally, and CI passes on ubuntu-latest and windows-latest.
- Full `pnpm test` passes while a CPU burner runs one busy loop per core (host check).
- No `timeout:` or wait deadline ≥ 1 s in `cli/test/*.test.ts` except through `helpers/timing.ts`; the guard test fails on a reintroduced literal.
- Latency assertions unchanged (diff shows no edits to `< 5000`, `< 600`).
- `pnpm lint`, `pnpm type-check`, `pnpm build`, `git diff --check` pass.

## Risks and open questions

- A 30 s budget makes a genuinely hung test slower to report. Acceptable: helpers fail earlier with diagnostics.
- If the stale-recovery test still fails on ubuntu with the larger bound, it points to zombie reaping, a product issue; then stop and bring it back as a finding.

## Out of scope

- Running test subprocesses from built JS instead of tsx (saves ~110 ms per process; needs a build step before tests).
- Serializing test files (`fileParallelism: false`).
- Product changes to watch/dispatch timing.

## Preflight warnings (from `fenrir doctor`)

- Version drift: agy 1.5.23 (tested 1.5.15 / 1.5.18), codex 0.173.0 (tested 0.171.0). The Windows smoke in PR #16 passed with these versions.
- agy auth: not checked (no non-billing probe); the planner run succeeded, so auth works.
- Reviewer is agy, not Codex as ADR 0001 acceptance item 3 says: the worker is Codex and the skill forbids same-vendor review of the main author. Recorded as a deliberate deviation.
