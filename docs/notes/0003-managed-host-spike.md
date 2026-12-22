# Managed host spike

Measured on 2026-12-22 on Windows with a throwaway supervisor script, a throwaway repository and Claude Code as a headless host (`claude -p`, Claude Sonnet 5.5). Codex was the worker and Antigravity the reviewer. The question: can a program start the host of a run, wake it when something happens, close it by rules, and give the next run a fresh session? The decision it led to is [ADR 0009](../decisions/0009-managed-host.md).

## Result

The fourth attempt ran two requirements in a row, the second building on the first.

| | First run | Second run |
| --- | --- | --- |
| Session | new | new, different id |
| Context, first call to last call | 12.6k → 24.6k tokens | 12.6k → 22.9k tokens |
| Host turns | 6 | 4 |
| Wall clock | 324 s | 247 s |
| Host cost as Claude Code reports it | $0.19 | $0.15 |

- Each run went through plan, sign-off, worker, review, merge and `summary.md`, and closed only after the script had checked tasks, merge and summary.
- The second host read one file of the first run: its `summary.md`.
- The reviewer found a real defect in the first run. The worker fixed it, but only the host checked the fix; no reviewer saw it.
- The host never tried to get around a denied permission.

## What failed first

1. **Wrong shell.** The headless host was offered PowerShell, so the allowed `Bash(...)` commands never matched.
2. **No shell.** Git was not in its default location. Claude Code offered its Bash tool only once `CLAUDE_CODE_GIT_BASH_PATH` was set.
3. **Rewritten commands.** A user-level hook put another program's name in front of `git`, so the rule for `git` did not match. The host reported this through `waiting-user`. The script answered "approved", which grants no permission, and the same question came back until the turn limit.

In the fourth attempt the rewritten form was allowed as well, and nothing was denied.

## Not covered

Both requirements were small. The user's answers were simulated. The merge was local, without a pull request or CI. No host code, subagents or UI prototype were involved, and no host other than Claude Code was tried.

## Trial of the implementation

The same day, the implementation of ADR 0009 ran two requirements in a row in another throwaway repository, again with Claude Sonnet 5.5 as the host and simulated answers. The host now carries the full fenrir skill, so it starts larger than in the spike.

| | First run | Second run |
| --- | --- | --- |
| Context with the requirement, first call | 21.7k tokens | 21.7k tokens |
| Context at the end | 38.8k tokens | 35.6k tokens |
| Host turns | 9, three of them after a block | 5 |
| Host cost as Claude Code reports it | $0.34 | $0.26 |

- The second host read only the first run's `summary.md`.
- The preflight named the missing shell, then the rewritten `git` commands. A refused test command ended in `blocked`. Each time `fenrir host resume` continued after the configuration was fixed.
- In the first run the host wrote the code itself; in the second a worker did.

It also showed two defects, both fixed with a guard:

- The detached supervisor started `git` without hiding its window, so console windows kept opening on the desktop. All child processes now hide their window, and a test checks the source for it.
- The second host saw no open decision and signed off its own plan. `fenrir mark build` and dispatches now need the user's answer in a managed run. A repeat with a similar requirement stopped at the sign-off.
