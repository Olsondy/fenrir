# ADR 0012: Lite and full levels, with fewer checks and corrections

- Status: accepted
- Date: 2026-12-25
- Amends: [ADR 0010](0010-light-and-full-process.md) (level names and lite process)
- Issues: [#99](https://github.com/Olsondy/fenrir/issues/99), [#92](https://github.com/Olsondy/fenrir/issues/92)

## Context

Two similar names described different things: one for the whole workflow and one for its shorter level. The full level was also easy to confuse with the ticket workflow that [ADR 0004](0004-lite-and-board-no-full-mode.md) ruled out.

In [#96](https://github.com/Olsondy/fenrir/issues/96), more than an hour passed from sign-off with no pull request open. The worker and host ran overlapping tests before CI would run them again, and three low findings on a passed review sent the card back to the worker.

## Decision

### Names

The workflow is fenrir. Its levels are `lite` for the short process and `full` for the complete process. The event log, status and board use those names. The level schema reads the old `light` value as `lite` in event logs and accepts it on input, so installed skills can still start runs. The CLI records the canonical name and compares it when checking if a level change needs the user's agreement.

### The lite process

1. The host writes a short plan and the user signs off. The plan partner writes no independent plan.
2. One card goes to the worker. The host checks the result once, after the worker hands it over.
3. The review role reviews once. Only a `high` finding sends work back after review and calls for a second review.
4. Open the pull request, run CI and ask the user to agree to the merge.

A broken acceptance criterion or a real defect in the host's check also sends the card back. The host lists smaller findings in the PR. They stay open unless the user asks to fix them. The full process keeps its handling of findings.

### Tests at both levels

- The card names affected tests, type-check, lint and the build when the change can break it. A card lists no command covered by another. It can ask for the full suite when the change affects it as a whole, such as a change to the test setup, and says why.
- The worker runs the card's checks. While debugging, it runs only the failing or affected cases. It repeats checks affected by later edits before handing over.
- The host runs the affected tests, type-check and lint. Run the full suite once in CI. Without CI, the host runs it once before the merge.

## Consequences

- An unexpected regression may first show up in CI and send a card back.
- In the next lite runs, compare worker time, time from sign-off to the merge question, and failures found only by CI with #96.
