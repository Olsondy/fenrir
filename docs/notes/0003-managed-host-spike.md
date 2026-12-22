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
