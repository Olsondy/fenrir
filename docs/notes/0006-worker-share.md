# The worker's share of a run

Why the fenrir skill gives implementation to the worker by default and sends findings back to it (§4.1 and §4.4). This changes step 2 of lite mode in [ADR 0001](../decisions/0001-headless-multi-vendor-lite-mode.md), which left the frontend and small changes to the host.

## The problem

From [issue #62](https://github.com/Olsondy/fenrir/issues/62), over nine lite runs in a real project:

- at most one task card per run, and none in two runs;
- the worker ran 0 to 15 minutes, in runs of up to several hours;
- the files it touched held at most about half of the changed lines of each pull request;
- it was never resumed: the host made every fix after a review.

The skill asked for this. It gave the host the frontend, small changes and every fix from review, and spoke of one card per dispatch. One reason was real: the Codex worker could not run most tests in its Windows sandbox. Since [issue #61](https://github.com/Olsondy/fenrir/issues/61) it runs the full test suite, type-check and build there ([docs/cli.md](../cli.md)).

## What was decided

- **Whoever writes the code tests it and fixes it.** The worker's session still holds the context of its code; the host would have to read it again.
- **The host edits a card's files only where behavior does not change.** A limit in lines was rejected: three lines can be the critical logic. No limit at all was rejected too: a typo would cost a whole resume.
- **The user decides after two resumes for the same finding, or more than three send-backs of one card.** At first the host took over after two resumes, so that the run would not stop. [Issue #93](https://github.com/Olsondy/fenrir/issues/93) changed that: more rounds rarely help a worker whose model has become worse, and every round, like a takeover, grows the host's conversation, the most expensive part of a run. The CLI enforces only the total per card, because it cannot tell whether two findings are the same.
- **The visible interface stays with the host.** It is adjusted against screenshots of the prototype, which a headless worker may not be able to see. The logic behind it goes to the worker.
- **Cards run one after another.** Two agents cannot work in one worktree, so cards side by side need a branch, a worktree and a dependency install each, and the host has to join them. The checks before the merge and at the end of a run know only the run's own branch: a card branch that nobody joined would go unnoticed. That needs a change to the CLI first.

## Measured once

The run that added the rules followed them, on Windows on 2026-12-24 with a Codex worker. Numbers are from its log and the diff before the second review.

- One card: the test named below. The worker ran 8 min 18 s in one attempt.
- It wrote 169 of about 290 changed lines, and all of the code. The rest is rule text and this note, which stay with the host.
- It ran the five verification commands of its card itself; all ended with exit code 0. The host's own round over the whole worktree found nothing in its work.
- The first review had five findings, all in the host's texts. So the worker was not resumed, and this run does not show how a resume works out in practice.

This was mostly a change of text. It says little about the worker's share in a run that is mostly code.

## Why sending work back needed no change to the CLI

A finished task can be set to `rework`, and `fenrir dispatch --resume` continues its agent. A resume must stay on its task, so a fix by the worker reopens the card's task instead of getting one of its own. A test in `cli/test/dispatch.test.ts` covers the whole sequence up to `fenrir mark merge`.
