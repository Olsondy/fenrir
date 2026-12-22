# ADR 0008: The board shows what was handed over

- Status: accepted
- Date: 2026-12-22
- Amends: [ADR 0002](0002-observable-workflow-board.md) (event log fields; `messages/` is never served)

## Context

The board shows the state of the work and each agent's activity, but not what the host and its agents told each other. To follow a handover the user opens task after task and pieces the order together.

A prototype over real runs showed what is missing:

- **What was sent is lost.** A dispatch records the role and the task, not the prompt. The prompt file may be rewritten before the next dispatch or lie outside the project; `--attach-diff` adds text that is in no file. In one run, four dispatches of the same task pointed at one file that had changed in between.
- **Questions have no text.** A host may set a task to `waiting-user` without a note, so the board says that the user must decide, but not what. The same holds for work sent back.

## Decision

- **Keep what was sent.** Every dispatch writes the exact text given to the agent (role instructions, prompt, attached diff) to `messages/<agent>-<attempt>.sent.txt`, before the agent record is published.
- **The start of a message is in the event log.** `agent.dispatched.sent` and `agent.exited.reply` carry the file name, the first 1000 characters and the full length. The conversation, its replay and a static export are therefore computed from the log alone. Both fields are optional: older logs stay valid, and their replies fall back to the agent's last recorded message.
- **A messages view.** The run page shows the handovers in order next to the graph and the task list: host to agent, agent to host, questions to the user and answers, the host's judgments, and what each running agent is doing. The graph stays the default view.
- **One narrow read route.** `GET /api/runs/<id>/message` serves one side of one agent attempt. The caller names the agent, the attempt and the side; the run's own records name the file. The general file route still refuses `messages/`. The server keeps its loopback binding and Host check.
- **A note where a reader needs one.** `fenrir task set` refuses `waiting-user`, `rework` and `--verdict needs_changes` without `--note`.

## Consequences

- The user can read each handover where it happened. Conversations between the host and the user stay outside fenrir: only recorded notes appear.
- Nothing reads these files back into an agent, so they add nothing to any agent's context.
- A run directory grows by one prompt, with its diff, per dispatch. Like the rest of `.fenrir/`, whether it is committed is the project's choice.
- A static export now contains the start of each prompt; the role instructions, diffs and the rest of long messages stay out.
- A host with an older skill gets an error that names the missing note, and can repeat the command with it.

## Alternatives considered

- **Record only the prompt file's path**: the file changes, may be outside the project, and lacks the attached diff.
- **Put the whole text in the event log**: diffs would make every reader of the log load them, and break the rule that one event is one small write.
- **A graph of agents and messages**: agents talk only to the host, so every run would draw the same star.
- **Ask for notes in the skill only**: real runs left them out.
