# Host context growth in a multi-run session

Measured from the Claude Code transcript of one host session in a downstream project, 2026-12-11 to 2026-12-12 (UTC). The host ran six lite runs back to back (two of them interleaved) on a model with a 1M-token context window. The rule it led to is "Context budget" in the fenrir skill (§2.2).

## Numbers

- 692 model calls over about 14 hours. Context at the first call: 57k tokens; peak: 969k; one automatic compaction near the end.
- Host cache reads: 336M tokens. Input of every dispatched agent in the six runs combined: about 58M tokens.
- Context at the start of each run grew with every run before it: 169k, 345k, 480k, 674k, 774k, 941k. The run that started at 774k made 104 calls and read 89M cached tokens.

## What filled the context

- `fenrir` commands (dispatch, watch, task, mark, status, doctor): 65 calls with small output.
- Output of 653 shell calls: about 970k characters (code reads, greps, test runs, git output).
- Content the host wrote through shell heredocs (receipts, PR bodies, tests, edit scripts): about 450k characters.
- Files written with the editor tool (a 27 KB prototype, an 18 KB page component, task cards, plans): about 280k characters.
- Hidden reasoning, kept across turns: roughly half of the session's 466k output tokens.

## Conclusion

Run records and CLI output are a negligible share. The context grows with the hands-on work the host does itself, and every later call pays for all of it again. Restarting the session per run would help but needs the user to remember it; keeping the hands-on work out of the host session does not.
