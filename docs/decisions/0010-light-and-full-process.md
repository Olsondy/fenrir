# ADR 0010: a light and a full process, and fewer host turns

- Status: accepted
- Date: 2026-12-24
- Amended by: [ADR 0012](0012-lite-and-full.md) (level names, lite process, where tests run), [ADR 0014](0014-sub-tickets.md) (sub-tickets replace chains of cards, a new session at the review)
- Amends: [ADR 0009](0009-managed-host.md) (when the host is woken, one session per run)
- Issue: [#82](https://github.com/Olsondy/fenrir/issues/82)

## Context

Every requirement went through the same process, whatever its size. The host does it in one conversation that grows, and every step reads that conversation again. For [#78](https://github.com/Olsondy/fenrir/issues/78) the host used 30 million input tokens, 98 % of them cached, in more than 130 steps, although a worker wrote most of the code. Handing out and checking eight cards, together with the panel the host wrote itself, was more than half of its cost.

## Decision

### Two levels

A run is `light` or `full`. The rules for the recommendation and what each level contains are in the [skill](../../skills/fenrir/SKILL.md). The user decides; the CLI records the choice in the event log, where the latest record wins, and shows it.

- The CLI does not judge the size of a requirement. It only refuses to change the level of a managed run without an answer from the user.
- A light run that needs more becomes full in the same run and keeps its work. Starting over would pay for the finished part twice.
- A run without a recorded level works as before.
- "Full" is a level of the lite mode. It is not the ticket workflow that [ADR 0004](0004-lite-and-board-no-full-mode.md) rules out.

### The supervisor starts queued cards

The host queues cards with `fenrir dispatch --after <task>`. The supervisor starts each one when the agent before it has finished, and wakes the host once at the end. The queue is in `host.json`, so it survives a restart.

A chain stops, and the host is woken at once, when an agent fails, when the next one cannot be started, or when a receipt does not start with `STATUS: done`. The exit code alone is not enough: a worker that stops because the interface cannot work also exits with 0, and the next card would build on half-done work. A missing line counts as not done, so a project with its own worker packet has to add it to use the queue.

Each card keeps its own worker session. A finding of the joint check goes to the card that owns the file, and several corrections can be queued like cards.

### A new session after the sign-off

The user's answer to the sign-off goes to a new session that has the rules, the requirement, the answer and the path of `plan.md`.

- **On the answer, not when the build begins.** The user may take hours to answer. Waking the old session only to record the sign-off would read its whole context again, probably without the cache.
- An answer that asks for changes also goes to the new session. `plan.md` therefore has to hold the decisions and their reasons before the question is asked.
- Without a recorded level or without `plan.md` the session stays the same.
- Vendors report cost per session, so the baseline of a turn starts again with the session. Totals count all sessions.

No other phase starts a new session. The review needs what the host learned when it checked the cards, and the last phases are short. This can change when runs with the new process have been measured.

## Consequences

- The host sees problems in the first card only after the chain, if the worker reported it as done. Its correction may then affect later cards. This is why a plan has at most four cards.
- Cards of a chain are not committed one by one.
- A second review in a light run needs a `high` finding. Fixes for smaller findings are covered by tests and CI only.

## Alternatives considered

- **A monitor starts the next card.** The queue would work without a managed host, but failures, restarts and `host stop` would need a second owner of the run's state.
- **Commit between cards.** Workers cannot commit, and a commit by the supervisor would record unchecked work.
- **One worker session for all cards.** Its context grows from card to card, which is the problem this decision solves for the host.
- **Success by exit code only.** Simpler, but see above.
- **A new session before the review too.** There is no measurement yet that shows it saves anything.
