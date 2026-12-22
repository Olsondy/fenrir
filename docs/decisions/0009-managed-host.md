# ADR 0009: fenrir can start and close the host

- Status: accepted
- Date: 2026-12-22
- Amends: [ADR 0001](0001-headless-multi-vendor-lite-mode.md) (the host is the user's own session)

## Context

The host is the conversation the user has open. Dispatched agents get a fresh session each time, but the host keeps everything it has seen: over six consecutive runs its context at the start of a run grew from 169k to 941k tokens ([note 0002](../notes/0002-host-context-growth.md)). A new session per run avoids this, but only if the user remembers to open one.

A spike let a script own the host's session ([note 0003](../notes/0003-managed-host-spike.md)). Two consecutive runs each started at 12.6k tokens, and the second read only the first one's summary. The attempts before it failed on the environment: a missing shell, and commands that did not match the host's permissions.

## Decision

### Three parts

- **Front**: the conversation the user has open. It starts a run, reports progress, passes questions to the user and passes the answers back. It does no work on the run.
- **Managed host**: a headless session that belongs to one run and does what the fenrir skill asks of the host.
- **Supervisor**: a background process of the fenrir CLI, without a model. It starts the host, wakes it, and closes it by the rules below. It exits while only the user can continue the run.

The host works in turns. It ends its turn whenever it has to wait, and no host process exists until the supervisor resumes the session. Closing a host means that its session is never resumed again.

### Configuration

- An optional `host` section in `.fenrir/config.yaml` turns this on. It names `kind`, `model`, `launch_args` and `max_turns` (default 30). Without the section, the user's conversation is the host, as before.
- The host's permissions are its `launch_args`, visible in that file. fenrir adds none and accepts no flag that bypasses the permission system. `fenrir setup` can draft the section; the user confirms it.
- The draft does not allow `gh pr merge`. Allowed-command rules guard against mistakes; they are not a sandbox, since `git` and test commands can run other programs.
- The first version supports `kind: claude` only, and one open managed host per project.

### Commands

| Command | Effect |
| --- | --- |
| `fenrir host start --run <id> --branch <b> --prompt-file <f> [--after-run <id>]` | Start the host of a new run. `--after-run` gives it the path of a finished run's summary, nothing else. |
| `fenrir host wait --run <id>` | Block until the host needs the user, is blocked or is closed; print one JSON event. |
| `fenrir host answer --run <id> --task <task> --file <f>` | Record the user's answer and wake the host. |
| `fenrir host resume --run <id>` | Continue the same session after a block, a crash or a restart. |
| `fenrir host stop --run <id> --reason <text>` | Close an abandoned run without the closing checks. |

### When the host is woken

- An agent of its run exited.
- The user answered.
- The checks of its pull request finished. The supervisor reads them through `gh`, so the host does not wait on CI inside a turn.
- It ended a turn although nothing is pending and the run cannot close. It is told what is missing.

### When the supervisor stops and asks for help

`blocked` is a state of its own, separate from a question to the user, because an answer cannot fix it. It names the cause and what to change:

- **Preflight failed.** The first turn runs fixed commands: `fenrir`, `git` in the main checkout and `git` in the feature worktree. The supervisor reads their results from the output stream, not from what the host says about them.
- **A permission was denied** and the host ended its turn without another way forward.
- **No progress**: the same question again after an answer, or two reminders without a change.
- **`max_turns` reached.**

### When the host is closed

The supervisor checks all of these itself:

1. Every task is `done` or `dropped`, and at least one is `done`.
2. The run's branch is merged: its pull request is merged on GitHub and contains the branch's last commit. Without a GitHub remote, the base branch contains that commit.
3. No agent of the run is running or unreported, and the feature worktree has no uncommitted changes.
4. `summary.md` exists in the run directory and has at most 6000 characters: what changed, public interfaces, decisions, open points.

A host is closed per run, not per ADR. An ADR may need several runs, and one session for all of them would grow again.

### Runs cannot mix

- `dispatch`, `watch`, `task` and `mark` require `--run`. Today they fall back to the last used run, so one run's records could land in another. `status` only reads and keeps the fallback.
- The host's environment names its run. The CLI refuses those four commands for any other run.
- `watch` refuses a managed run outside its supervisor: each agent exit is reported once, and the front would take it from the host.

### A fix after review is reviewed

`fenrir mark merge` refuses while the latest review verdict is `needs_changes`. A later review must pass, or, when the review cycles are used up, the user must decide in a task that depends on that review. This holds for every run, managed or not.

### The user stays in charge

- Sign-off, merging and every action the project's rules reserve for the user are asked through `waiting-user`.
- Sign-off is checked, not only asked for: `fenrir mark build` and every dispatch except the plan partner's are refused until the front has passed on an answer after the sign-off phase began. In a trial the host had signed its own plan because it saw no open decision.
- The front passes on what the user said. It never answers for the user.
- With the drafted permissions, the front merges after the user agrees, then tells the host.

### What is recorded

`host.json` in the run directory holds the session id, state and turn count. The event log gains the host's start, turns with their usage, blocks and closing, so the board shows its state, context size and cost. The host's output goes to `logs/`, which the board's message route does not serve.

## Consequences

- A run starts at the same context size however many came before it. Within a run the context still grows, so the skill's context budget still applies.
- The host cannot see the front's conversation. Whatever matters must be in the prompt file, so the front has to write the requirement down completely.
- The user talks to the host through the front. A discussion with many turns, such as shaping a requirement, belongs before `host start`.
- The front's conversation still grows, but only by events, questions and answers.
- Scripts that rely on the current run for `dispatch`, `watch`, `task` or `mark` must pass `--run`. The skill already does.
- fenrir does not pick the next piece of work: the user or the front starts every run. ADR 0004's "no work queue" stands.

## Acceptance

Before this is released, two real requirements run back to back on a GitHub repository with pull requests and CI, with real answers from the user:

- the second host's first call is no larger than the first one's by more than the size of the summary;
- one of the runs includes code written by the host;
- a denied permission ends in `blocked`, and `host resume` continues after the configuration is fixed;
- killing the supervisor during a run loses no agent result, and `host resume` continues.

The results are in [note 0004](../notes/0004-managed-host-acceptance.md).

## Alternatives considered

- **Tell the user to start a new conversation per run.** No code, but it depends on memory, which is what failed.
- **Compact or clear the user's conversation between runs.** fenrir cannot trigger it, compaction keeps a summary of everything, and clearing removes the conversation the user is working in.
- **Run the host as a subagent of the conversation.** It works only in tools that have subagents, ends with the conversation, and cannot be checked or resumed by the CLI.
- **Close per ADR.** Fewer sessions, but the context grows across the runs of one ADR.
- **Let the host decide when it is finished.** A model's claim is not evidence; every closing rule can be checked by a program.
