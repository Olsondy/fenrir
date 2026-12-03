# Lite acceptance run on fenrir itself

First requirement run on the new runtime in lite mode, for issue #9 and ADR 0001 "Acceptance". Run id `dispatch-flaky`, branch `fix/dispatch-test-flakiness`, 2026-12-03 (UTC), on Windows 11 with Node 22.20. The run's plans, card, receipt, reviews and timeline were committed with that change (f353e6e, `.fenrir/runs/dispatch-flaky/`) and later removed from the tree: the repository does not keep its own run records.

## Requirement

Make `cli/test/dispatch.test.ts` reliable under machine load. It had failed intermittently on a loaded macOS machine, once on ubuntu CI (stale-recovery test) and once on Windows (concurrent dispatch test).

## Setup

- Host: Claude Code (this session) with the `fenrir` skill.
- `.agents/fenrir.yaml`: planner agy, worker codex (`--sandbox workspace-write`), reviewer agy, `review.max_cycles: 2`, `runs.track: true`.
- `fenrir doctor` warnings: version drift (agy 1.5.23, codex 0.173.0); agy auth not checkable.

## Timeline

| UTC | Step | Who |
| --- | --- | --- |
| 10:40:11 | Preflight, partner prompt | host |
| 10:40:34–10:41:10 | Independent plan, first attempt: empty response (headless agy denied a shell command; fenrir reported success) | agy, 36 s |
| 10:40:40–10:43:16 | Host plan written without reading the partner's | host |
| 10:43:42–10:49:27 | Partner plan, resumed session told not to run commands | agy, 5 m 45 s |
| 10:49:31–10:50:53 | Partner claims checked against the code; plans merged with adoption record | host |
| 10:50:53–11:02:01 | Waiting for sign-off | user, 11 m 08 s |
| 11:02:01–11:03:40 | Host product fixes committed, task card written, worker dispatched | host |
| 11:03:40–11:10:21 | Task card 1 (test changes) | codex, 6 m 41 s |
| 11:03:40–11:05:45 | Adapter fix, skill wording, issue #17, in parallel with the worker | host |
| 11:10:25–about 11:25 | Receipt checked against the diff; one gap fixed by the host; verification (5 full runs, 30 isolated stale-recovery runs) | host |
| until 11:58:53 | First load test interrupted with the session; pause with the user (see below) | — |
| 11:58:53–12:02:53 | Bounded load test (not met) | host |
| 12:06:42–12:11:37 | Review cycle 1: `needs_changes`, 5 findings | agy, 4 m 55 s |
| 12:11:43–12:15:22 | All 5 findings verified and fixed, guards extended | host, 3 m 39 s |
| 12:15:32–12:18:51 | Review cycle 2 (fresh session): `passed` | agy, 3 m 19 s |

Agent work time: 21 m 16 s (planner 6 m 21 s, worker 6 m 41 s, reviewers 8 m 14 s). Every agent exit was picked up by `fenrir watch` and acted on within 4–6 s. Idle time between steps came only from human decisions: sign-off (11 m) and the pause after the interrupted load test.

## ADR 0001 acceptance items

1. **Independent plans, merged, signed off: met.** Claude and agy planned independently. The adoption record shows the partner was right where the host was wrong (the stale-recovery failure was an orphaned state lock, not slow startup) and lists rejected partner points with reasons. The user signed off with two decisions and one correction.
2. **Backend work to Codex via a task card, inside its sandbox; host commits and pushes: met.** Codex edited only `cli/test/**` and `cli/vitest.config.ts`. Its sandbox also blocked `pnpm` (EPERM on the user-level pnpm config), so it reported verification as not run; the host ran it.
3. **Review with `needs_changes → fix → passed`, one finding turned into a mechanical check: met, with a deviation.** The reviewer was agy, not Codex, because Codex wrote most of the diff. Cycle 1 returned 5 findings; all were fixed; cycle 2 passed. Findings became checks: `timing.test.ts` now also rejects a numeric test timeout after the test body (the form it missed), and the cross-adapter test covers whitespace-only and empty output.
4. **CI before merge:** recorded in the PR.
5. **Pickup within 1 minute, little idle time: met.** 4–6 s per pickup. Without the two human pauses, wall clock stayed within minutes of agent plus host work.
6. **Swapping agent kinds is a config change: met.** This run moved the reviewer from Codex to agy by editing one `kind`; `dispatch.test.ts` covers kind selection from config.

## Comparison with the v1 run (dev-sop, tickets #3–#8, 2026-11-26)

| | v1 (Herdr panes, 6 tickets) | lite (headless, 1 requirement) |
| --- | --- | --- |
| Completion detection | screen marker plus pane state; a background wait never matched `done` | process exit, recorded by the monitor, `fenrir watch` returns one event |
| Pickup after an agent finished | twice about 2 h (#6 report → cycle-2 review; #7 passed → merge) | 4–6 s every time |
| Wall clock | 4 h 22 m for six tickets, about 4 h of it the two gaps | see timeline; idle only on human decisions |
| Transport failures | update dialog swallowed a prompt; waits never woke the host | none; one vendor permission problem (below), now reported as a failure |

The two runs differ in size, so the comparison is about stability and idle time, not total duration.

## Load test (not met)

Acceptance in the plan included a full `pnpm test` with one busy loop per core. The first attempt used burners without their own deadline; the session was interrupted before they were stopped and the machine stayed saturated for longer than intended. The rerun used burners that exit on their own after 4 minutes and a suite bounded at 210 s, announced to the user beforehand. Result: the heaviest dispatch test exceeded the 30 s budget and the suite did not finish (131 passed, 1 timed out, 9 not run). Tracked in #18 (fewer processes per test). The races found in this run are fixed independently of load.

## What the run found in fenrir

- **Empty replies counted as success** (fixed here): claude and agy adapters accepted an empty final message; now a failure with a diagnostic naming denied tools.
- **Monitor state write race** (fixed here): `session_id` could be published before `monitor_pid`.
- **State lock held across `git worktree add`** (#17).
- **Headless reviewers that cannot run commands**: agy denies shell commands in headless mode, and session `permissions.allow` rules passed with `--settings` did not take effect in two attempts. The host wrote `git log` and `git diff` into a git-ignored `.fenrir-review/` directory for the reviewer. fenrir could provide review inputs itself.
- **Windows command-line limit**: the review diff (28 KB) could not be passed inline in the prompt (documented 32,767-character limit).
- **`runs.track: true` and private paths**: raw `run.json`, logs and agent messages contain absolute local paths, which this repository's rules forbid. Only the host-authored files, the card, the receipt and the reviews are committed, with local paths replaced by `<repo>`.
- **Cross-vendor review is a recommendation**: the user corrected the skill wording at sign-off; users may run two vendors or one.
