# Plan: reliable dispatch tests under load

Run: `dispatch-flaky` · Branch: `fix/dispatch-test-flakiness` · Mode: lite (one requirement, two non-blocking changes: test reliability, plus two small product fixes found while diagnosing it).

Inputs: `plan-host.md` (Claude), `plan-partner.md` (agy, written without seeing the host plan). Every partner claim adopted below was checked against the source at `c8b5df9`.

## Plan

### Goal

`pnpm test` fails only when fenrir is broken, on loaded macOS, Windows and both CI runners. Tests keep proving the same behavior.

### Root causes (verified)

1. **Stale-recovery test can orphan the state lock** (explains the ubuntu CI failure exactly). `waitFor` polls `run.json` without the lock and sees `session_id` right after the monitor's `rename`; the test then `SIGKILL`s the monitor before its `withRunLock` `finally` removes `.fenrir/state.lock`. The lock stays forever, `watch --timeout 4` cannot acquire it and exits 3, and `afterEach` waits 10 s for a dead monitor, hitting the 10 s hook timeout. Matches both observed errors (`expected 3 to be 2`, `Hook timed out in 10000ms`). A longer `--timeout` would not fix it.
2. **Monitor's first state write races its own session-id write** (`cli/src/run/worker.ts`). The stdout handler writes `session_id` while the main path writes `pid`/`monitor_pid`; whichever takes the lock first wins, so readers can see `session_id` with `monitor_pid: null`. Tests that wait for `session_id` and then use `monitor_pid` fail intermittently.
3. **Time budgets are tighter than the work and incoherent with each other.** Idle dispatch tests take 1.8–3.6 s against vitest's 5 s default (Windows, measured); each boots 2–4 Node processes plus git. `waitFor` (10 s) and `cli()` (15 s) outlive the 5 s test timeout, so slow runs fail with "Test timed out" instead of the helper's diagnostic. `fake-agent.cjs` releases its gate after 8 s on its own, so gated tests can lose their running agent under load.
4. **Wall-clock assertion that includes git startup**: the lock-contention test asserts `watch()` returns within 600 ms, but that span includes `projectPaths` (two git processes).

### Changes

Product (`cli/src`):

- `run/worker.ts`: until startup completes, the stdout handler only records the session id; the first `updateAgent` writes `{ pid, monitor_pid, session_id? }` together; later session-id updates chain on `pending`.
- `run/store.ts`: `atomicWrite` removes the temp file only when `rename` did not happen.
- `adapters/claude.ts`, `adapters/agy.ts`: success requires a non-empty final message (codex already does). An empty agy response with `denied_actions` gets a diagnostic final message naming the denied tools; Claude's `permission_denials` likewise. (Found in this run: agy's headless permission denial came back as `status: SUCCESS`, `response: ""`, and fenrir reported success with an empty plan.) **See open decision 1.**

Tests (`cli/test`):

- New `helpers/timing.ts`: `testTimeoutMs = 30_000`, `hookTimeoutMs = 30_000`, `within(fraction)` returning a wait strictly below the test budget. `vitest.config.ts` uses them on every platform (replaces the Windows-only branch).
- `dispatch.test.ts`:
  - `waitFor`, `cli()` and bounding `watch --timeout` values derive from `helpers/timing.ts`.
  - Stale recovery: take and release the state lock (`await withRunLock(root, async () => {})`) before killing the monitor, so the kill cannot land inside a write.
  - `afterEach`: if the monitor is dead, do not wait for it; if it outlives a short wait, `SIGKILL` monitor and agent.
  - Lock contention: the holder releases the lock only after `watch()` returns (fallback timer from the budget); assert `code 3`, `released === false`, `reported_at === null`. Proves the deadline without a wall-clock bound that includes git.
  - "Reports within five seconds": bound becomes 10 s with `--timeout 15`, title updated. Still far below the ADR's 1-minute pickup and well under the watch timeout, so it still proves event-driven return.
- `fixtures/fake-agent.cjs`: gate fallback 8 s → 60 s (`afterEach` kills leftovers).
- `cli.test.ts`, `doctor.test.ts`, `skills.test.ts`: subprocess timeouts from `helpers/timing.ts`.
- Guard (correction becomes a guard): new `timing.test.ts` fails when a `cli/test/*.test.ts` file has a numeric `timeout:` literal or `Date.now() + <literal>` deadline instead of `helpers/timing.ts`, with the message "derive waits from test/helpers/timing.ts".
- Adapter tests: a table-driven case across all adapters that an empty final message is never `ok`, so a new adapter cannot regress (guard for the adapter finding).

Skill wording (user correction at sign-off): cross-vendor review is the recommended default, not a hard rule. A user may run only two vendors, or one, and review by the main author's vendor is then allowed and recorded in the review file and PR. What stays hard: an agent session never reviews its own work, and every review uses a fresh session. Update `skills/fenrir/SKILL.md` (§5, §8), `skills/fenrir/roles/reviewer.md`, the `.agents/fenrir.yaml` comment, and `docs/decisions/0001` only if it states the stronger rule.

Docs: `docs/cli.md` notes that success requires a non-empty final message and that denied tools are reported; `AGENTS.md` Verification gets one line on `helpers/timing.ts`.

### Split of work

- Card 1 → worker (codex): all test changes above.
- Host (Claude): the three product changes, the adapter guard test, skill wording, docs, verification, commits, PR.
- Review: agy (different vendor from codex, the main author).

### Acceptance criteria

- `pnpm lint`, `pnpm type-check`, `pnpm build`, `git diff --check` pass.
- Full `pnpm test` passes 5 consecutive runs on Windows, and once while a CPU burner runs one busy loop per core.
- Stale-recovery test passes 30 consecutive isolated runs.
- CI passes on ubuntu-latest and windows-latest.
- First monitor state write contains `pid` and `monitor_pid` (and `session_id` if seen); a test asserts no record has `session_id` with `monitor_pid: null`.
- An empty claude/agy final message is reported as `failed` with a diagnostic; the cross-adapter test covers all three kinds.
- The timing guard fails on a reintroduced literal timeout.

### Verification commands

`pnpm lint`, `pnpm type-check`, `pnpm test`, `pnpm build`, `git diff --check`; scoped: `pnpm --dir cli exec vitest run <files>`.

## Adoption record

**Both plans agree**

- 30 s test and hook budget on every platform, replacing the Windows-only case.
- Helper waits (`waitFor`, `cli()`) and subprocess timeouts in sibling test files must sit below the test budget.
- Latency/deadline behavior must still be proven; no new dependencies; no change to the documented lock-abandonment contract.

**Adopted from the partner, and why**

- Root cause 1 (orphaned lock in the stale test) with the lock barrier and a robust `afterEach`. Verified: unlocked `waitFor` read, kill before `finally`, and the `afterEach` 10 s wait all exist as described. The host plan blamed slow startup; that would not explain a lock that never frees.
- Root cause 2 (session-id write races the pid write) and the merged first write. Verified in `worker.ts`.
- Signal-based lock-contention test instead of the 600 ms wall-clock bound. Verified that the span includes `projectPaths`.
- `fake-agent.cjs` gate fallback 8 s → 60 s. Verified at line 28.
- `atomicWrite` skips the temp-file `rm` after a successful rename. Small and correct.
- "Within five seconds" → 10 s. The ADR bound is 1 minute; 10 s under a 15 s timeout still proves event-driven return.

**Partner points rejected, and why**

- Split `state.lock` into `dispatch.lock` + `state.lock`. The convoy is real (dispatch holds `state.lock` across `git worktree add`, blocking monitors' first write and every `watch`), but it changes the concurrency design and its documented contract, and its link to the observed Windows failure is marked `(guess)`. Too large for this lite run. **See open decision 2.**
- Template git repo copied per test, and moving many tests from CLI subprocesses to in-process calls. Large rewrite of the test file with coverage risk; with coherent budgets and the two race fixes it is not needed to meet the goal. Possible later speed-up.
- `Promise.all` for the two git calls in `projectPaths`. Minor saving, unrelated to the failures.

**Host points dropped, and why**

- "No product changes": the verified races are in product code.
- "Raise the stale test's `--timeout` to fix it": wrong mechanism (see root cause 1); the bound is still derived from the budget, but the fix is the barrier.

**Host points kept that the partner lacked**

- Single timing source plus a guard test (correction becomes a guard).
- Cross-adapter empty-message guard.

## Open decisions

1. **Include the adapter fix (empty final message counts as success) in this run?** Recommendation: yes. It hit this very run, it is small and isolated, and without it a lite host can merge an empty plan or review. Option "no": track it as its own issue; this run stays test-only plus the worker race fix.
2. **State-lock split (`dispatch.lock`).** Recommendation: defer to its own requirement and open an issue now. It is a real production issue (concurrent dispatches during a slow `git worktree add` can hit "Agent monitor did not start within 10 seconds"), but it is a design change. Option "include": the run grows to a third change and review risk rises.

## Sign-off

- By: the user, in the host session, 2026-12-03 (UTC).
- Decision 1: include the adapter fix (empty final message is a failure) in this run, as recommended.
- Decision 2: defer the state-lock split; open a GitHub issue for it now, as recommended.
- Correction: cross-vendor review is recommended, not mandatory (users may run two agents); skill wording changes in this run.
- Recorded deviations from ADR 0001 acceptance: reviewer is agy, not Codex (the worker is Codex, and cross-vendor review is the recommended default); the planner's first headless turn returned empty because agy denied a shell command, recovered by resuming the session.
