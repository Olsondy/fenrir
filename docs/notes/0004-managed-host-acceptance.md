# Managed host acceptance

Run on 2026-12-22 on Windows against the acceptance list of [ADR 0009](../decisions/0009-managed-host.md). Two issues of this repository ran back to back with Claude Code (Claude Opus 5.6) as the managed host, real pull requests, CI on Ubuntu and Windows, and the user's own answers. Antigravity planned and reviewed; Codex was the worker of the second run.

## Result

| Requirement | Result |
| --- | --- |
| The second host's first call is no larger than the first one's by more than the summary | Met: 15,351 and 15,373 tokens |
| One run includes code written by the host | Met: the host wrote all code of the first run |
| A denied permission ends in `blocked`, and `host resume` continues | Met in the earlier trial ([note 0003](0003-managed-host-spike.md)); neither run here was blocked |
| Killing the supervisor loses no agent result, and `host resume` continues | Met in a separate trial, see below |

| | #17 (PR #69) | #64 (PR #71) |
| --- | --- | --- |
| Host turns | 10 | 10 |
| Host context at the end | 188k tokens | 163k tokens |
| Host cost as Claude Code reports it | $5.25 | $3.06 |
| Review cycles | 2 | 2 |
| Start to close, including waits for the user | 144 min | 69 min |

Both runs closed by rule. Of the first run, the second host read only `summary.md`. The costs leave out the other agents, whose CLIs report none.

## Killed supervisor

A throwaway repository without a GitHub remote, with real agents, Claude Sonnet 5.6 as the host and simulated answers. The supervisor was killed twice in one run:

1. **While the plan partner worked.** The agent ran on to its own end and its result was recorded. `host wait` returned `interrupted`, and `host resume` continued. The agent had failed because its own permissions refused a command, which had nothing to do with the kill; the resumed host dispatched it again.
2. **During a host turn.** The turn's process was gone by the time of the resume. `host wait` returned `interrupted`, and `host resume` continued with a new turn in the same session.

The run then went through sign-off, host-written code, review and a local merge, and closed by rule after 8 turns.

## Observations

- **A late answer costs more.** The last turn of the first run cost $1.58, that of the second $0.13. The first came 77 minutes after the turn before it and read 188k tokens outside the prompt cache; the second came after 29 minutes and read almost everything from it. The cache had most likely expired.
- **An interrupted turn has no usage record.** The killed host turn has no `host.turn_ended` event, so its cost is missing from the run's total.
- **Batched records.** The kill trial was the first run with `fenrir task batch`: 23 records in 7 calls. The two runs before it, without the command, made 37 calls for 39 records and 35 calls for 37 records. The trial's requirement was far smaller, so this says nothing yet about the tokens saved.

## Not covered

No UI prototype was involved, no host other than Claude Code was tried, and only one managed host was open at a time.
