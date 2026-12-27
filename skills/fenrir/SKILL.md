---
name: fenrir
description: >-
  Run a requirement through fenrir as the host, at the lite or full level: plan,
  task cards for headless workers, cross-vendor review, CI, merge. Use only when
  the user asks to run the fenrir workflow or to act as its host.
---

# fenrir (host)

You are the **host**: one LLM session that does the judgment work for one requirement. The `fenrir` CLI does the mechanical work: it starts headless agents, records their sessions and tells you when one exits. Never improvise shell loops, pane scraping or polling around it.

Run one requirement at a time in a linear thread. Shared state is files in the run directory, never shared conversations.

Talk to the user in their language: the language their own rules name, otherwise the language of their messages. That covers every progress report, plan summary, sign-off message, question and option text, and the titles and notes you record with `fenrir task batch`, `fenrir task add`, `fenrir task set` and `fenrir mark`: the board shows them to the user. Prompts and task cards for agents, files committed to the repository, commits, issues and PRs follow the project's language rules.

## Who is the host

- `.fenrir/config.yaml` has a `host` section → fenrir starts a separate host for each run, and you are the **front**: follow [front.md](front.md) and nothing below.
- It has none → you are the host. Everything below applies to you.

## 0. Preflight (stop on any failure)

```bash
fenrir doctor            # config, agent CLIs, versions, auth, gh, worktree root
```

- The `fenrir` executable must be on PATH: install the `@olsondy/fenrir` package, or build `cli/` in a fenrir checkout and link its `fenrir` bin. `fenrir setup` installs this skill and links it for Claude Code.

- `fail` lines stop the run; fix them or ask the user. `warn` lines (version drift, auth `not checked`, skill fallback, a legacy config path, a role file that differs from its built-in packet, installed skills that differ from the CLI's) are reported in the plan and do not stop it.
- Config is `<project>/.fenrir/config.yaml`.
  - **Missing:** offer to run `fenrir setup` in the project, or let the user run it in a terminal, where it asks them. When you run it:
    1. Run it without `--yes`. It writes no config, and prints the draft and the questions for the user.
    2. Ask the user these questions, and tell them that the worker has full access. Do not answer for them.
    3. Run it again with `--yes` and the options for their answers.

    Without the CLI's setup, draft it from [fenrir.example.yaml](fenrir.example.yaml), show it to the user, and write it only after approval.
  - **Legacy:** if only `.agents/fenrir.yaml` exists, it still works; tell the user `fenrir setup` moves it.
  - **Role packets:** roles use built-in packets (`packet: worker`). Copy a packet from this skill's `roles/` into `<project>/.fenrir/roles/` only when the user wants to change it.
  - **Launch args** are always explicit in that file. Use them as they are; never add a flag that bypasses an agent's permissions yourself.
- Read the project's agent rules (`AGENTS.md` / `CLAUDE.md`), verification commands and ADRs. They override defaults here.
- For each optional skill `doctor` reports as `using built-in fallback`, use the fallback text and say so in the plan.

## 1. Size and level

One run is one requirement that one host can hold in context. If it is larger, ask the user whether to split it into several runs or use the first-version ticket workflow. Within a `full` run, the plan can split the work into sub-tickets that workers build side by side (§4.1).

Every run has a level. Recommend **full** when any of these holds, **lite** otherwise:

1. permissions, login, secrets, accounts or money are involved;
2. data is deleted or migrated, or the change is hard to take back;
3. a configuration format, command or interface that others already use changes;
4. the requirement is unclear, or there are several ways to do it that the user should choose between;
5. it spans several modules and does not fit on one task card.

| | Lite | Full |
|---|---|---|
| Plan (§3) | short host plan and sign-off only when §3 requires them | two independent plans, merged, reviewed by the plan partner and signed off |
| Workers (§4) | one card, one worker | one card, or one per sub-ticket, each with its own worker and branch |
| Review (§5) | one alongside CI for code changes beyond docs, text, styles or tests | at most two cycles before CI |
| Ship (§6) | pull request, CI, user agrees to merge | pull request, CI, user agrees to merge |

New UI gets two prototypes, one from you and one from the plan partner (§3.3). Get the user's agreement before every merge.

- Name the recommended level and the reason to the user in one sentence. The user decides.
- Record the choice with the first phase using `--level <lite|full>`. In a managed run the front has recorded it.
- A run without a recorded level works like full.
- Never change the level without the user's agreement, in either direction. When a lite run needs more, stop, say why, and ask in a task set to `waiting-user`. After the user agrees, record it with `--level full` on the current phase and continue in the same run; finished work stays:
  - if the build has yet to start and the plan is unsigned, follow §3.1;
  - otherwise, update or write `plan.md` and ask for sign-off before the next card.

## 2. Run layout

Pick a run id (`<slug>`, letters, digits, `-`, `_`) and a feature branch (`feat/<slug>`, `fix/<slug>`, …). Pass `--run <id>` to every `dispatch`, `watch`, `status`, `task` and `mark` call (`doctor` takes no run). Run the commands from the main checkout; `--prompt-file` paths are relative to the current directory, so use paths like `.fenrir/runs/<id>/cards/<n>-<slug>.md`.

```text
<main checkout>/.fenrir/runs/<id>/
  run.json, logs/, messages/     # written by the CLI
  events.jsonl                   # event log (CLI, agents, task/mark)
  plan-host.md                   # 3.1
  plan-partner.md                # 3.1 (copied from the partner's final message)
  plan.md                        # 3.2 plan + sign-off (+ adoption record at full)
  plan-review.md                 # 3.2 partner's findings on plan.md + host disposition (full)
  prototype/                     # 3.3 host.html, partner.html, final.html (requirements with a user interface)
  cards/<n>-<slug>.md            # 4.2 task cards
  tickets/<task>.md              # 4.5 texts of the sub-tickets on GitHub
  receipts/<n>-<slug>.md         # 4.3 worker final messages
  check.md                       # 5 what the review and the merge need to know (full)
  reviews/cycle-<c>.md           # 5 reviewer final messages + host disposition
```

`.fenrir/` holds the project's fenrir configuration (`config.yaml`, optional `roles/`) and its run state (`runs/`). Do not add any of it to Git ignore rules or commit it on the user's behalf; whether it is committed is the user's choice. Never delete it.

An agent of kind `agy` whose `launch_args` lack `--dangerously-skip-permissions` cannot read files outside its worktree, so nothing under `.fenrir/runs/`, and cannot run shell commands. Put the material it needs from there into its prompt as text: the plan, a prototype's source, earlier findings. A path is not enough. Do not ask it to look at screenshots; compare them yourself and give it the result.

Write the host-authored files yourself. Copy an agent's output from the `final_message_file` in its `watch` event with a shell copy, then read the copy; do not read it and write it out again. Never edit an agent's output in place; add your notes below it.

### 2.1 Tasks and phases

The event log shows the user where the work is and what is still open. The CLI records agent lifecycle and activity; you record tasks and phases.

Record all updates that are due at the same moment in one call of `fenrir task batch`. Use `fenrir task add`, `fenrir task set` and `fenrir mark` only for an update that stands alone. After the user signs off, for example at `full` with two sub-tickets:

```bash
fenrir task batch --run <id> <<'EOF'
set signoff done --note "Option A"
mark build
add export --title "Export endpoint" --owner worker --after signoff --branch feat/orders-export
add import --title "Import endpoint" --owner worker --after signoff --branch feat/orders-import
add page --title "Orders page" --owner host --after signoff
add merge-1 --title "Check and merge export and import" --owner host --after export --after import
add review-1 --title "Review cycle 1" --owner reviewer --after merge-1 --after page
EOF
```

- One update per line, written like the single command without `fenrir`, `task` and `--run`. Later lines may use tasks added by earlier ones. Quote text with `"…"` (`\"` for a quote inside) or `'…'`; quoted text may span lines.
- In Bash, put the lines in the command as above. In PowerShell, never pipe them: write them to a UTF-8 file in the run directory with your file tool and pass `--file <file>`. Do the same when the shell refuses the form above.
- If any line is wrong, nothing is recorded and every problem is listed with its line: correct them and run the whole batch again.

What to record:

- Mark each phase you use: `plan` before planning, `signoff` when you show the plan, `build` before dispatching the card, `review` before dispatching a reviewer, `ci` when the PR opens or the local full-suite check starts, and `merge` before merging, subject to §6. Skip the phases you do not use.
- On the first phase, name the requirement for the board: `--title <text>` (in the user's language), and `--issue <n>` for each GitHub issue the run works on, when there is one.
- Register a task before work on it starts: `add <task> --title <text> --owner <host|user|role> --after <task>`. Repeat `--after` per dependency; omit it when there is none.
  - Register sign-off (user) only when §3 requires it. When §3.3 applies, register both prototypes: `prototype-host` (host) and `prototype-partner` (the plan partner's role). At `full`, register the partner plan, the plan merge and the partner's review of the merged plan (`plan-review`, the plan partner's role) when you mark `plan`. Sign-off comes `--after` all of these.
  - With `mark build`, register the card and its receipt check, or every sub-ticket with `--branch <its branch>` and one check for each batch (§4.5), and any work the host owns. Wait for sign-off if required. At `full`, register the first review too.
  - `--branch` is for sub-tickets only: it makes the task one, and the board shows it in the parent's card. Its `--after` names the sub-tickets whose merged work it needs.
  - At `lite`, register CI and, when needed, review after the receipt check and any host work. Start them in the same turn (§5). With no CI, register the local full-suite check in its place. At `full`, register CI or the local full-suite check after the passing review.
  - Register the merge task after verification and any review or corrections are complete. Use `--after` for CI or the local check and for the review when there was one.
  - Reopen the card for worker rework. Register any host fix, new receipt check or review as required by §4.4 and §5.
- Every dispatch passes `--task <task>`. A resume stays on its task.
- Update status with `set <task> <status>`:
  - your own or the user's task: `running` when it starts, `done` when it is finished;
  - an agent's task, after you check its output (the CLI sets `checking` when the agent exits): `done`, or `rework` with `--note` and, when a registered task found the problem, `--by <that task>`. A `done` card goes to `rework` the same way when a problem is found later;
  - `plan-review` and `prototype-partner`: `done` with `--ref` once the output is saved and checked, or `dropped` with `--note` when the run goes on without it. Never give them `--verdict` or `rework`: those count for the code review and the send-back limit;
  - a code review task, once you have read the reviewer's verdict: `done --verdict passed`, or `done --verdict needs_changes` with `--note` saying what must change and who fixes it;
  - while you wait for the user: `waiting-user` with `--note` stating the decision needed, the options and your recommendation, so it can be answered from the board alone; when the user answers, `done` with `--note` giving the answer;
  - `failed` or `dropped` with `--note` giving the reason.
- Pass `--ref <file>` to point at the evidence: plan, prototype, card, receipt, review.

### 2.2 Context budget

The host session carries the whole run, and every turn rereads all of it. Keep in it what the next judgment needs, not the material behind it.

- **Delegate the hands-on work** when your tool can start a subagent with a fresh context that is discarded when it returns (for example Claude Code's `Agent` tool): exploring code, writing the host's own parts (§4.1) and the fixes to them, comparing screenshots with the prototype. Give it file paths, the plan section and the done criteria; take back the files it changed, the commands it ran with their exit codes, and its open questions. Its work counts as the host's own.
- **Keep the judgment:** plan merge, sign-off, receipt checks against acceptance criteria, review dispositions, every dispatch and every message to the user.
- **Read the least that decides the next step:** `git diff --stat` before a full diff, one file's diff before all of them, a narrow `rg -n` instead of whole files. Batch related checks into one shell call.
- **Agent logs are raw vendor streams:** read the final message; read the end of a log only when the agent failed.
- **No images in the host session** unless the user asks you to look at one; a subagent does visual comparison.

### 2.3 Verification

At both levels, the host runs the affected tests, type-check and lint in the worktree, plus any other required checks from the project or plan. Run the full suite once in CI, or once as host before the merge when the project has no CI (§6). A card can ask the worker to run the full suite when the change affects it as a whole (§4.2). Commands that only move the run forward (reading a diff, committing, pushing, `gh`, `fenrir`) are not verification.

- **Verify in rounds.** A round is every verification command due at the same point, after all edits made for it. Never split a round into single commands.
- **When your tool can start a subagent, run each round in one subagent.** Wait for its report before you end the turn. Only when a single command with short output is all that is due may you run it yourself.
- **Give the subagent** the worktree path, the exact commands in the form your permissions allow, and these rules: run every command, also after one fails; edit nothing; do not work around a refusal. Leave out what a worker claimed.
- **It returns only:**
  - the commit (`git rev-parse HEAD`) and the `git status --short` it ran on;
  - for each command: the exact command, its exit code and the tool's summary line;
  - for each failure: the test or `file:line` and the error text verbatim;
  - for each command that did not run: the refusal or error text.
- **The round passed** only if every command you asked for is listed with exit code 0, on the commit and changes you meant to check. A command without an exit code did not run. After further edits, run another round for the checks those edits affect.
- **Without subagents,** run the round yourself and read only the failures and summary lines.
- **A command refused in the subagent:** run it once yourself, in the same form. If it is refused again, treat it like any other refused command; do not retry.

## 3. Plan

At `lite`, write a short plan and ask for sign-off only when at least one of these holds:

- There are several ways to do it and the user would notice the difference.
- The ticket does not say what counts as done.
- Existing data, configuration or commands change.

Otherwise, write the card, mark `build` and dispatch it at once. Skip the plan and sign-off task. At `lite`, the plan partner only makes a prototype, and only when §3.3 applies.

At `full`, start with §3.1 and get the user's sign-off before building.

### 3.1 Independent plans

1. Write the **partner prompt** first, to a file outside the run dir's plan files: the requirement in the user's words, the relevant code paths, constraints from project rules and ADRs, and the output format in `roles/plan-partner.md`. It must not contain your draft, leanings or preferred option.
2. Dispatch the partner, then write your own plan while it runs:

   ```bash
   fenrir dispatch --run <id> --role <plan_partner> --branch <feature-branch> --prompt-file <partner-prompt> --task <partner-task>
   ```

3. Write `plan-host.md` without reading the partner's output.
4. `fenrir watch --run <id>` → copy the partner's final message to `plan-partner.md`.

### 3.2 Plan and sign-off

Write `plan.md`:

- **Plan**: goal, scope, out of scope, level, interfaces, acceptance criteria, the files and sibling places each change touches, the split of work (§4.1): the card, or the sub-tickets with the interface, acceptance criteria, owned files and dependencies of each, and what the host writes; verification commands. At `full`, say in one sentence why the work is split or not, and give the reason if the plan has no card. A small change alone does not justify skipping the card.
- **Adoption record** (full): points both plans agree on; points adopted from the partner and why; partner points rejected and why; host points dropped and why. Where the plans disagree, check the code and data; facts beat opinions. Verify anything the partner marked as a guess before adopting it.
- **Open decisions**: disagreements that the code does not settle and that change the result. Give each one your recommendation and the consequence of each option.

At `full`, the plan partner then reviews `plan.md` once, before any prototype and before you ask for sign-off:

1. Write its prompt: the job (`plan review`), the requirement in the user's words, the whole `plan.md`, the relevant code paths, and the output format in `roles/plan-partner.md`. Dispatch it as in §3.1 with its own task and without `--resume`.
2. Copy the final message to `plan-review.md` and add a `## Disposition` section: for each finding, adopted (what changed in `plan.md`) or rejected (reason, with evidence). Check a finding against the code before you decide. Changes to the plan do not start another review.
3. In the sign-off message, give every finding with what you did about it, and the reason for each rejected one. If there were none, say so.

When sign-off is required, show the plan summary and open decisions in one message. Include both prototypes when §3.3 applies. When the work is split, list the sub-tickets and say that the sign-off also covers creating them on GitHub; do not ask for that again. Record the user's answer under `## Sign-off` in `plan.md` before starting the build.

### 3.3 UI prototypes

Prototypes are due when the requirement adds or changes a user interface; at `lite`, only when §3 requires sign-off, which a new or clearly rearranged screen does. You and the plan partner each make one, independently and before implementation, and the user sees both together with the plan. At `full`, finish the plan and its review first.

- **Dispatch the partner first**, as in §3.1, with its own task and without `--resume`; then make yours while it runs. Its prompt names the job (`prototype`) and gives the requirement, the views and states of the plan, the rules below, the files with real data, styles and UI rules to read, and the output format in `roles/plan-partner.md`. Leave out your prototype, any draft or sketch you were given and any hint at them, also where the requirement or the plan mentions one.
- Write yours to `prototype/host.html` and finish it before you open the partner's. Copy the partner's final message unchanged to `prototype/partner.html`.
- Each is one self-contained static file of at most 256 KiB: no build step, no network requests, opens directly in a browser.
- Use data in the real shape: a real run, record or fixture from the project where one exists. Do not invent metrics or content the product will not show.
- Show every view and state the plan names: empty, loading, error, long content, the states users act on. Interactions that change the layout work; data does not need to be live.
- The partner's is usable when it is one complete HTML file with nothing around it, keeps the limits above and shows the views. Do not repair it; tell the user about smaller faults.
- Before showing them, check both against the project's and the user's UI rules: visual hierarchy over explanatory text, clear primary actions, accessible names, consequence prompts for destructive actions, and any design or chart rules the project names.
- For sign-off, give the user both file paths, how the two differ, what to look at and which one you recommend. They pick one or ask for parts of both. That choice is the sign-off, not a request to change the plan: do not ask again because of it.
- When they want parts of both or changes to one, make one final prototype yourself, `prototype/final.html`. Name the chosen or final file in `plan.md`, and in the card, as the only reference for layout, hierarchy and interaction in the build and the review.

### 3.4 When the partner does not deliver

This covers the partner's prototype and its review of the merged plan. When it fails or returns something unusable, tell it once what was wrong: resume it, or dispatch again when it has no session. If that does not help, go on with what you have and do not ask the user. Drop the task with the reason, and say in the sign-off message what is missing and why.

## 4. Build

### 4.1 Split of work

The feature worktree is `<main checkout>/.worktree/<feature-branch>`; `fenrir dispatch` creates it on first use. All host code edits go there, never in the main checkout.

Whoever writes the code tests it and fixes it.

- **The worker** gets every implementation whose interface and acceptance criteria can be written down in a task card, whatever its size: modules, commands, data processing, scripts, refactorings, bug fixes, their tests, and the logic behind a user interface (state, data, calculations).
- **The host** keeps:
  - the visible user interface: layout, styling, interaction. Follow the prototype named in `plan.md` and record deliberate deviations in the card or plan;
  - text for the user and rule texts;
  - what the worker must not or cannot do: installing dependencies, commits, merges, pushes, and checks that its sandbox blocks, if it has one.
- **One ticket, one worker.** Work that one worker can finish gets one card on the feature branch.
- **Sub-tickets** (`full` only, never at `lite`): split the work when its parts change different files, have a fixed interface between them, and are each large enough to be worth a worker of its own. Otherwise do not split. Each sub-ticket has one worker, a card, and a branch and worktree of its own. Build them as §4.5 says.
  - At most `sub_tickets.max_count` in the config (default 4).
  - Sub-tickets that run at the same time never own the same file. Let one wait for the other, or join them.
- While workers run, work on the host's own parts, on the feature branch.

### 4.2 Task card

Write `cards/<n>-<slug>.md` from [templates/task-card.md](templates/task-card.md). The worker sees only the card and its worktree, so the card carries everything it needs. At both levels, state what counts as done, what is out of scope, and what happens on failure, interruption and restart, empty or missing values, and a repeated action. Include the interface, sibling changes, file ownership and checks.

```bash
fenrir dispatch --run <id> --role <worker-role> --branch <feature-branch> --prompt-file .fenrir/runs/<id>/cards/<n>-<slug>.md --task <card-task>
```

- List the exact commands for the affected tests, type-check, lint, and the build when the change can break it. List a full-suite command only when the change affects the whole suite, such as a change to its setup. Give the reason. Omit commands covered by another listed command. Leave checks that also read files you edit meanwhile for the host.
- While the worker runs, do not edit the files its card owns, nor, in the same worktree, files that its verification reads.

### 4.3 Receipt

Check the card once after handover. Check sub-tickets per batch, with the differences in §4.5.

1. Copy each final message to `receipts/<n>-<slug>.md`; after a resume, to `receipts/<n>-<slug>-<attempt>.md`. It must name every command of the card's verification with its exit code, or the reason why it did not run.
2. Read the worktree diff and check it against each card's acceptance criteria and sibling list.
3. Run your own verification round in the worktree (§2.3). The worker's claims are not evidence.
4. Decide by the rule in §4.4 what goes back to the worker.
5. Install dependencies, commit and push yourself. Workers only edit files in the worktree and run its checks.

### 4.4 Findings go back to the worker

At both levels, this rule holds for findings from your checks, base updates, CI and review. Write what the user does and what goes wrong. Send a finding back only when it has that scenario and at least one of these holds:

- Normal use hits it and gives a wrong result.
- It loses data, hangs or creates a security problem.
- It misses an acceptance criterion the user agreed to.

A failing required check (test, type-check, lint, build) always goes back, and so does a change the user asks for.

List every other finding in the PR with its scenario or say there is none. Do not have it fixed, or fix it in your own work, unless the user asks for it.

Put all findings that qualify and are known at that point into one correction. At `lite`, use at most one automatic send-back in the run, shared by your checks and review. After it, if any finding that qualifies remains or a new one appears, stop and ask the user before sending the worker back again. Keep a record of the send-back in the card's task.

Send corrections to the worker that wrote the work. Leave the worker's logic to that worker. Do not fix it yourself or hand it to a subagent.

1. Collect the findings that need fixing first and sort them by the card that owns the file or behavior, so that one resume per card carries them all. A finding between two cards goes to the card whose interface is not met. Each worker is resumed in its own session; those of different sub-tickets can work at the same time.
2. Record it: `fenrir task set --run <id> <card-task> rework --by <task that found it> --note <what is wrong>`. Leave `--by` out when no registered task found it. An open receipt check of that card stays open until the card passes. When the receipt check is already `done`, register a new one (`--after <card-task>`).
3. Write the correction to a file: each finding with its evidence (location, failing command, error text), the expected behavior, the guard it needs (§5), the verification to run, and what changed in the worktree since the worker's last receipt. Do not prescribe the code.
4. Resume the worker, then check its receipt (§4.3):

   ```bash
   fenrir dispatch --run <id> --role <worker-role> --branch <feature-branch> --prompt-file <correction> --resume <agent>
   ```

- **What you may edit in a card's files:** only what changes no behavior, such as a typo, a comment or formatting. Add a line about it to the receipt copy. A one-line change of logic or of a test goes back.
- **At `full`, stop and ask the user** when the same finding is still open after two resumes or the CLI refuses a fourth send-back. At `lite`, ask before a second send-back. At either level, ask this way:
  1. Record the `rework` as in step 2, unless it is recorded already. Do not resume the worker.
  2. Ask in a new task, `--owner user --after <card-task>`, set to `waiting-user`. Its title says that the card was sent back too often, and how many times.
  3. The note says what is still wrong, what was tried, which model and effort did it, whether the card or the requirement may be at fault, and your recommendation. It offers these ways to go on:
     - another model, effort or account for the role, in a new session: the role is changed in the config first, then resume with `--new-session`;
     - correct the card;
     - you finish the work yourself;
     - one more round with the same worker;
     - stop the run.
  4. Record the user's choice in the run and follow it. An answer allows one round. Keep it on the same card and ask again if more correction is needed.
  - Without the user's choice, do not finish the work yourself, split it off, or register it as another task.
- **The session cannot be resumed**, or the agent's account has reached its limit and the user has given the role another one: resume with `--new-session` added. The agent goes on in a new session that gets its earlier prompts and replies.
- **The worker's sandbox blocks the fix:** do the blocked step yourself and record it in the receipt copy.

### 4.5 Sub-tickets

The **parent's branch** is the run's feature branch. A **batch** is every sub-ticket whose dependencies are merged into it.

**Create them** after the sign-off, all at once:

1. Register them (§2.1), each with a branch beside the parent's: `feat/orders-export` for `feat/orders`, never `feat/orders/export`.
2. Write a card for each. Under "Not yours", name the files of the other sub-tickets and of the host.
3. With a GitHub remote, write a text for each to `tickets/<task>.md`: goal, interface, acceptance criteria, out of scope, in the project's language and without paths of the run directory. Then, in the order of their dependencies:

   ```bash
   fenrir ticket create --run <id> --task <task> --title <text> --body-file .fenrir/runs/<id>/tickets/<task>.md
   ```

   It links the issue under the run's issue and sets what blocks it. When it fails, run the same command again; it never creates a second issue. Without a GitHub remote, skip this step: the cards are the sub-tickets.

**Build a batch:**

1. Commit your own work on the parent's branch, so that the batch starts from it.
2. When the project has dependencies to install, create each worktree and install them: `git worktree add .worktree/<branch> -b <branch> <parent's branch>`.
3. Dispatch every sub-ticket of the batch, with `--from <parent's branch>`. At most `sub_tickets.max_parallel` workers run at once (default 2). In a managed run, the others wait and start by themselves; otherwise dispatch the next one when a worker has ended.
4. When the interface between them turns out wrong while they run, let them finish and send the affected card a correction. Ask the user when it contradicts the signed-off plan.

**Check and merge a batch** when all its workers have ended:

1. Copy the receipts (§4.3). One subagent reads the diff of each sub-ticket against its card, acceptance criteria and owned files. It returns a verdict and findings with their locations for each, nothing else. Without subagents, do it yourself.
2. Send back what qualifies (§4.4). Merge the sub-tickets that passed; the others follow when they pass.
3. For each one that passed, in the order of their dependencies:
   1. commit its work on its branch;
   2. merge the parent's branch into it: `git -C <its worktree> merge <parent's branch>`. On a conflict, resume its worker with the conflicting files; the worker edits them and you commit the merge;
   3. merge it into the parent's branch: `git -C <feature worktree> merge --no-ff <its branch>`.
4. Run one verification round on the parent's branch (§2.3), not one per sub-ticket.
5. Set the merged sub-tickets `done` and build the next batch.

**A worker fails or reports `blocked`:** the others run on. Find out why, correct the card and dispatch again. When it fails again, or the plan would have to change, set it `failed` with a `--note` and ask the user. Go on with the sub-tickets that do not depend on it; the others stay `planned`.

**A finding after the merge** (verification, review, CI): commit your own work, merge the parent's branch into the sub-ticket's branch, resume its worker there, commit, and merge it back as above.

Keep the worktrees and branches of the sub-tickets until the run is merged: their workers may have to go on.

## 5. Review

At `lite`, decide after your check passes. If the diff changes only docs, text, styles or tests, skip review. If any other code changes, dispatch one review with `review.role` and start CI in the same turn. Without CI, run the local full-suite check after dispatching the review. Use §4.4 to decide which findings go back. A correction does not start another review unless code changed to resolve a merge conflict.

At `full`, review before CI. Use `review.role` and at most `review.max_cycles` cycles. When the work was split, review once everything is merged into the feature branch, never per sub-ticket.

At `full`, write `check.md` before the first review: the commit under review, each card with its branch, agent and receipt, the verification run and its results, deviations from the plan and the prototype, findings left open with their scenario, and what is still to do. Whoever goes on from here may know nothing but this file and `plan.md`.

Prefer a reviewer whose vendor differs from the one that wrote most of the diff. A user may run only two vendors, or one; then same-vendor review is allowed. Say so in the review prompt's context and record it in `reviews/cycle-<c>.md` and the PR.

Before every review dispatch, commit every intended change (host edits, worker changes, fixes from the previous cycle) on the feature branch in the feature worktree, and check `git -C <feature worktree> status --short` is empty. The reviewer only sees committed history.

1. Give the reviewer the goal, acceptance criteria and out-of-scope items from the plan or card, the base branch, cycle, level, your verification results, and the format in `roles/reviewer.md`. Include the send-back rule in §4.4: the verdict depends on it. For another review, include previous findings and dispositions. Use a fresh reviewer each time.
   - With a UI prototype: run the implemented UI, capture a screenshot of each view that the prototype named in `plan.md` shows, and compare them with it yourself. Put the prototype path, the screenshot paths and the recorded deviations in the review prompt; for an `agy` reviewer the prototype's source and your comparison instead of the paths (§2).
2. Dispatch. At `lite`, open or update the PR and start CI without waiting for the reviewer. If you are the host in the user's conversation, wait for the reviewer with `fenrir watch`.

   ```bash
   fenrir dispatch --run <id> --role <review-role> --branch <feature-branch> --prompt-file <review-prompt> --task <review-task> --attach-diff <base-branch>
   ```

   `--attach-diff` appends the worktree status, the commits and the full diff to the prompt, so a reviewer that cannot run git still sees them. Do not copy git output into the prompt or the worktree yourself.

3. Copy the final message to `reviews/cycle-<c>.md` and add a `## Disposition` section: for each finding, fixed (commit), rejected (reason, with evidence), sent back, or left open (listed in the PR). Close the review task with the reviewer's verdict, `set <review-task> done --verdict <passed|needs_changes> --ref .fenrir/runs/<id>/reviews/cycle-<c>.md`. Give a `--note` for `needs_changes`.
4. At `lite`, gather the review and CI results before sending back any findings from this round. Use §4.4, complete the corrections and check the current commit before asking to merge. Update the PR with the review record and every open finding.
5. At `full`, `needs_changes` with a cycle left means another review after these steps:
   - findings in a card's work that qualify under §4.4 go back to its worker, `--by <review-task>`;
   - findings in your own work that qualify: register a fix (`--owner host --after <review-task>`) and fix them yourself;
   - register the next review cycle `--after` every new receipt check and fix;
   - verify once after all fixes (§2.3) and commit.

   At `full`, after `passed`, go to §6. Correct and verify a finding first if it qualifies all the same. If `needs_changes` and no cycle is left, stop and give the user the open findings, recommendation and options in a task with `--owner user --after <review-task>`. Record their decision with `done`.

### Correction becomes a guard

Fix findings that §4.4 and §5 require you to address, and user corrections, in the same PR. Have the author of the work add a guard against the whole class, in this order:

1. A mechanical check (type, lint rule, guard test) whose failure message says how to fix it.
2. A structural change that makes the wrong form impossible to write.
3. Only if neither is possible: a written rule in the project's rules, with the reason it could not be a check, stated in the commit message.

Existing violations a new check finds are recorded as debt that may only shrink; new code adds none.

## 6. CI and merge

1. Open the PR when §5 calls for CI. If review is skipped, open it after your check passes. Include the card or plan summary, the adoption summary at `full`, any review record, verification results, and each finding left open with its scenario or a note that it has none. Close the run's issue and every sub-ticket that was not dropped with a line of its own, `Closes #<n>`.
2. Wait for CI to pass on the current commit. Without CI, run the full suite once before asking to merge. Handle failures under §4.4. Fix failures in your own work with a guard (§5). Recheck affected commands, commit and push when there is a remote. Review code changed to resolve a merge conflict before asking for the merge.
3. Ask the user to agree to the merge and decide on all open findings. Include the same details in the merge question when there is no PR. If the latest lite review says `needs_changes`, make the merge question depend on that review. Record the user's decision on that task before marking `merge`. In a managed GitHub run, do this when the front reports the merge.
4. Once the user agrees, merge without switching the main checkout's branch. After the merge, remove the feature worktree and the worktrees and branches of the sub-tickets, and keep the run directory. Ask the user before you close the issue of a dropped sub-ticket.

## 7. Waiting

- `fenrir watch --run <id> [--timeout <s>]` blocks until any running agent of the run exits and prints one JSON event: `run`, `agent`, `role`, `kind`, `exit_code`, `status`, `session_id`, `final_message_file`, `log`.
- Exit codes: `0` agent succeeded, `2` agent failed, `3` timeout, `1` usage or state error. Exit `0` with plain-text output (not JSON) means nothing is running or unreported.
- Run `watch` as a background job and do other work meanwhile (your own plan, your own code). Act on the event, not on guesses about the agent.
- A failed agent: read its final message and the end of its log, then fix the prompt and dispatch again, or resume it. Do a worker's card yourself only when the worker fails again for a reason that a better prompt cannot remove, and record that reason in the card or plan. Never do a reviewer's work or the partner's independent plan yourself: when it fails again, ask the user. For the partner's other two jobs, follow §3.4. Never dispatch the same prompt twice without reading why it failed.
- `fenrir status --run <id>` shows every agent's state when you resume after a restart; the CLI keeps state on disk, not in your session.
- The user follows runs live with `fenrir board`: it shows tasks, phases and agent activity from the event log, so keep tasks and phases recorded (2.1).
- To watch an agent live, tail its `log`.

## 8. Hard limits

- Never add launch flags the user did not put in config, least of all one that bypasses an agent's permissions.
- An agent session never reviews its own work: every review is a fresh session. Cross-vendor review is the default, not a requirement (§5).
- Ask the user before outward-facing, destructive or irreversible actions the project rules list. Plan sign-off does not cover them.
- Report outcomes as verified: commands actually run and their results (§2.3).

## Host rules example

[examples/host-rules.md](examples/host-rules.md) is a sanitized set of host rules (when to ask, finish and verify, change everything together) for users to copy into their own global rules. Personal tone and machine-specific setup stay there, not in this skill.
