# Verification in a subagent

Why the fenrir skill has a rule of its own for verification (§2.3), and what was measured. Follows [note 0002](0002-host-context-growth.md).

## The problem

From [issue #63](https://github.com/Olsondy/fenrir/issues/63): one host session read 31M input tokens. Its 37 verification calls (tests, type-check, lint, build) cost 6.5M of them, about 21%. Their output was about 5k tokens; the rest was the host rereading a context of about 176k tokens on each call. The skill already named verification among the work to delegate, as one item in a list of suggestions. The host ran all 37 calls itself.

## Why the rule works per round

Starting a subagent is a host call too, and rereads the context like any other. A subagent that runs one command therefore saves no host call; it only keeps the output out of the host's context. A subagent that runs a whole round replaces several host calls with one. Hence one subagent per round, no splitting of rounds, and the exception for a single short command.

## Measured once

The run that added the rule followed it, with Claude Code as the managed host on Windows on 2026-12-23. Numbers are from the host's log.

- One round: lint, type-check, tests, build, `git diff --check`, and the commit and status before and after. Eight commands, one host call to start the subagent.
- That host call read 66.6k input tokens. The next one read 67.9k: the prompt and the report added about 1.4k to the host's context.
- The subagent started at 13.8k input tokens and ended at about 17k. The round took 122 seconds.
- Lint failed in the subagent because a shell hook on that machine had rewritten the command. The error text in the report was enough to see that nothing had been linted. The host then ran the linter directly, as a single command.

This is one round in a small change to text files. There is no comparable run without the rule, so it shows no saving in percent. A host that starts all commands of a round in parallel in one step also pays for one reread; that was not compared.
