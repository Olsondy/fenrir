# ADR 0014: Sub-tickets that one host runs in parallel

- Status: accepted
- Date: 2026-12-26
- Amends: [ADR 0004](0004-lite-and-board-no-full-mode.md) (large requirements), [ADR 0010](0010-light-and-full-process.md) (several cards in a chain, new sessions), [ADR 0012](0012-lite-and-full.md) (cards at `full`), [ADR 0013](0013-more-work-for-the-plan-partner.md) (the split is part of the plan)
- Issue: [#91](https://github.com/Olsondy/fenrir/issues/91)

## Context

A plan at `full` could have up to four cards. They ran one after another on one branch, although their interfaces were fixed and they rarely touched the same files. Worker time for first attempts in three runs:

| Run | Cards | One after another | Longest card |
|---|---|---|---|
| [#78](https://github.com/Olsondy/fenrir/issues/78) | 8 | 47 min | 9 min |
| [#80](https://github.com/Olsondy/fenrir/issues/80) | 3 | 46 min | 19 min |
| [#82](https://github.com/Olsondy/fenrir/issues/82) | 2 | 36 min | 29 min |

The difference between the last two columns is the most that running side by side can save. A card was also visible only inside its run: it had no ticket of its own.

Splitting a requirement into several runs, as ADR 0004 asks, plans, signs off, reviews and merges each part separately. The host is the expensive part of a run, so this multiplies the cost it should reduce.

## Decision

A **ticket has one worker**. A requirement that needs more than one is split into **sub-tickets**, which one host plans once and runs side by side. The rules are in the [skill](../../skills/fenrir/SKILL.md) (§3.2, §4).

### What a split is

- Only a `full` run may be split, and it does not have to be. `lite` never is; the CLI refuses it.
- The split is part of the plan, so the user signs it off once with everything else. The host then creates the sub-tickets on GitHub without asking again. The parent ticket exists before the run.
- Without a GitHub remote the run works the same and the task cards are the sub-tickets.
- A sub-ticket is a run task with a branch. There is no other mark, so the two cannot disagree. Its status is the status of the task.
- `sub_tickets.max_parallel` (default 2) limits the workers at once, `sub_tickets.max_count` (default 4) the sub-tickets of a run.

### Branches

- Each sub-ticket has a branch and a worktree of its own, started from the parent's branch. The host merges it into the parent's branch. There is one pull request, one review and one question before the merge.
- A sub-ticket that needs another one starts after that one is merged into the parent's branch.
- The parent's branch is merged into the sub-ticket's branch first. A conflict therefore always lies in the worktree of the part that comes later, and its worker resolves it.
- `fenrir host check`, `fenrir mark merge` and closing a run require every sub-ticket's branch to be in the parent's branch.

### Slots instead of a chain

- The host dispatches everything that can run. What exceeds the limit waits in `host.json`, and the supervisor starts it when a worker ends.
- The host is woken once, when nothing runs or waits any more. A failed worker, a receipt that does not say `done`, or a start that fails wakes it at once, while the others run on.
- A waiting entry that cannot start is dropped and reported. The entries after it do not depend on it, unlike in a chain.
- `dispatch --after` and its chain stay for runs that were open during the update. The skill no longer uses them.

### A small host

- One subagent compares the diffs of a batch with their cards. The host gets its verdict and findings only.
- One verification round runs after the batch is merged, not one per sub-ticket.
- The first result of the review goes to a new session, which gets the rules, the requirement, `plan.md` and `check.md`. ADR 0010 left this open until there was a reason: with several workers, the session that brought their work together is the longest one, and `check.md` holds what the review needs from it.

### GitHub

- `fenrir ticket create` creates an issue, links it under the parent and sets what it is blocked by. It can do nothing else, so a managed host needs no right to use `gh api`.
- It is safe to repeat: a marker in the issue's body finds an issue that was created but not recorded.
- The pull request closes the issues. The front closes the ones that were dropped, after asking the user.

### The board

The home page has one card per requirement. The sub-tickets are shown inside the parent's card and never have one of their own. The board stays a view: it starts nothing.

## Consequences

- Several workers use tokens at the same time, and their tests share the machine.
- Conflicts and interfaces that do not fit together show only when a batch is merged. This is why sub-tickets that run together never own the same file.
- A project with a managed host has to allow `Bash(fenrir ticket:*)` before it can split a run. `fenrir doctor` says so.
- The dependencies of each worktree are installed separately.
- ADR 0004 still holds: there is no ticket queue and no host that only dispatches. A requirement too large for one host is still split into several runs.

## Alternatives considered

- **Several runs, one host each.** Possible with `host.max_open`, but every part pays for its own plan, sign-off, review and merge.
- **Parallel cards in one worktree.** No merges, but the workers would see each other's half-finished files, and their tests would fail for reasons that are not theirs.
- **One pull request per sub-ticket.** More checks and more questions to the user for one requirement.
- **Refuse a dispatch beyond the limit.** Simpler, but a third independent part would wait for another turn of the host.
- **Wake the host for every worker that ends.** Each wake reads the whole conversation again, mostly to find that others still run.
- **Let the host use `gh api`.** It could then change anything in the repository.
