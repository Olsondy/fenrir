# ADR 0012: Lite and full levels, with fewer checks and corrections

- Status: accepted
- Date: 2026-12-25
- Amended by: [ADR 0013](0013-more-work-for-the-plan-partner.md) (prototypes by the plan partner, findings at `full`), [ADR 0014](0014-sub-tickets.md) (one worker per ticket, sub-tickets at `full`)
- Amends: [ADR 0010](0010-light-and-full-process.md) (level names and lite process)
- Issues: [#99](https://github.com/Olsondy/fenrir/issues/99), [#92](https://github.com/Olsondy/fenrir/issues/92)

## Context

Two similar names described different things: one for the whole workflow and one for its shorter level. The full level was also easy to confuse with the ticket workflow that [ADR 0004](0004-lite-and-board-no-full-mode.md) ruled out.

In [#96](https://github.com/Olsondy/fenrir/issues/96), more than an hour passed from sign-off with no pull request open. The worker and host ran overlapping tests before CI would run them again, and three low findings on a passed review sent the card back to the worker.

## Decision

### Names

The workflow is fenrir. Its levels are `lite` for the short process and `full` for the complete process. The event log, status and board use those names. The level schema reads the old `light` value as `lite` in event logs and accepts it on input, so installed skills can still start runs. The CLI records the canonical name and compares it when checking if a level change needs the user's agreement.

### The lite process

1. Ask for sign-off on a short host plan only when options would make a difference the user notices, the ticket lacks acceptance criteria, or existing data, configuration or commands change. A new or clearly rearranged screen is such an option and gets a prototype. Otherwise dispatch the card at once. The plan partner writes no independent plan.
2. One card goes to the worker. The host checks the diff and runs the affected checks itself.
3. After the host check passes, skip review for changes limited to docs, text, styles or tests. Give other code changes one review alongside CI. Review code changed to resolve a merge conflict again.
4. For each finding, name what the user does and what goes wrong. Use the same rule for the host check and review. Send it back only for a wrong result in normal use, data loss, a hang, a security problem, a missed acceptance criterion or a failing required check. List all other findings in the PR with their scenario, or say they have none.
5. Group all qualifying findings known at the time in one automatic send-back for the run. Ask the user if a qualifying finding remains or appears afterwards. The author fixes the work. Get the user's agreement before every merge.

Full runs and runs without a recorded level keep their plans, sign-off, review and handling of findings.

### Cards at both levels

State what counts as done and what is out of scope. Cover failure, interruption and restart, empty or missing values, and repeated actions.

### Tests at both levels

- The card names affected tests, type-check, lint and the build when the change can break it. A card lists no command covered by another. It can ask for the full suite when the change affects it as a whole, such as a change to the test setup, and says why.
- The worker runs the card's checks. While debugging, it runs only the failing or affected cases. It repeats checks affected by later edits before handing over.
- The host runs the affected tests, type-check and lint. Run the full suite once in CI. Without CI, the host runs it once before the merge.

## Consequences

- An unexpected regression may first show up in CI. Rare defects can stay open if the user agrees to merge.
- In the next lite runs, compare worker time, time from sign-off to the merge question, and failures found only by CI with #96.
