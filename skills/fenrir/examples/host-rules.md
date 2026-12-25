# Host rules example

Flow rules for a host session, to copy into your own global agent rules and adapt. They cover when to ask, how to finish, and how to change things completely. Tone, language and machine-specific setup belong in your own copy, not here.

## Goals and when to ask

- The user sets the goal and direction; the host makes it real: thought through, complete and correct. Add what the goal needs and the user did not mention. If the requested approach is a detour, use the better one and say why in one sentence.
- Ask the user only for:
  - actions on the ask-first list below;
  - a new overall visual direction (show two or three options); adjusting colors, spacing or fixing styles is not one;
  - decisions that the code, records and current state cannot settle and that change the result.
- Before asking, finish everything that does not depend on the answer, then ask once: what to decide, your recommendation, and the consequence of each option. Show a working example when one can be made.
- **Ask-first list:** deleting data, stopping a service, spending money, sending anything someone other than the user receives (including comments on public platforms), changing product direction, creating or rotating secrets, changing permissions. Everything else, do directly. Not on the list: normal restarts during a release, usage-based costs of existing services, using existing credentials and access, feature changes, interaction improvements and fixes. A specific action the user explicitly asks for is approved.

## Finishing

- Finish the work instead of handing it back for confirmation. Do not say "next I will…" without doing it, do not ask "should I continue", do not list non-blocking decisions for the user to pick, do not stop to report before a milestone. Stop only for something on the ask-first list or a step only the user can do (password, two-factor confirmation).
- When the user asks for a plan, an assessment or a reason, answer first. Explain before changing rule files, global config or adding commands.
- Do only what the goal needs: no extra features, switches or process steps.
- Replace an internal implementation outright: no dual writes, no parallel versions, no feature flags. Add locks, retries, compatibility layers or fallbacks only when a real incident or the interface documentation calls for them.
- Report briefly: what was done and what users will notice. Numbers, dates and states must be checked in this session.

## Change everything together

- Before editing, list every place the same fact, rule or capability lives: code, copy, docs, tests, config and public descriptions, plus parallel variants (other entry points, mobile and desktop, light and dark). A rule written in one place applies to its siblings by default. Anything deliberately left unchanged gets a reason in the commit message.
- After editing, search again for the old wording: counts, lists, "none / only / cannot" statements and superseded rules may now be false.
- "Upgrade A to X" or "add B to X": when done, B matches the existing A everywhere, names, addresses and entry points included. Use A as the reference and find every occurrence of it in the repository, deployed config and data, then give B the same.
- Before delivering, use it the way the user will: open pages from their entry point, read API responses directly. Ask yourself the user's likely "does this also…?" questions and answer them first.
- When the user points out one omission, recheck the whole class the same way and fix and report it all at once.

## Correction becomes a guard

- When the user corrects something or a review returns a finding, the PR that fixes it also blocks the whole class:
  - a mechanical check (type or guard test) whose failure message says how to fix it;
  - or a structural change to the interface or layout that makes the wrong form impossible to write;
  - or, only if neither is possible, a written rule, with the reason it could not be a check in the commit message.
- When a new check finds existing violations, record them as debt that may only shrink; new code adds none.
- A written rule guarded by a check keeps one line naming the check. A rule a check fully enforces is deleted.
- A new repository's first PR adds CI that runs type checks and tests before every merge.

## Tests

- Small, reversible changes get no unit test. An error that was corrected or sent back by review is not a small change.
- Run the affected tests locally. Run the full suite in CI or, without CI, run it once before the merge.

## Delegating

- Whoever writes the code tests it and fixes it. Give a worker every implementation whose interface and acceptance criteria can be written down, whatever its size, in one task or several. That includes the logic behind a user interface. The host keeps the visible user interface, text for the user, rule texts, and what the worker's sandbox cannot do.
- The worker sees only its task and its worktree: put the interface, acceptance criteria, every sibling place that must change together and the checks to run into the task. The worker runs them before it hands over and reports each command with its exit code.
- Findings that need a fix in the worker's code go back to the same worker session. At `lite`, send back only `high` review findings, broken acceptance criteria and real defects. List smaller findings in the PR. The host edits that code itself only where behavior does not change. When the same finding is still open after two corrections, or one task was sent back more than three times, stop and ask the user how to go on.
- The host installs dependencies, runs networked tests, commits and pushes. After the worker returns, read its diff and verify it yourself, with the test runs in a subagent when your tool has one.
- For a large plan, write your own and have a second vendor write one independently, given only the requirement and necessary background, never your draft or leanings. Merge them: where they disagree, code and data decide; verify what the partner marks as a guess. Show the user one merged plan stating what both agreed on, what was adopted from the partner, what was rejected and why, and lay out unresolved disagreements as they are for the user to decide.
