---
name: dev-sop
description: "Run the multi-agent development SOP as the host (主控): dispatch GitHub Issue tickets to role agents (prd / design / frontend / backend / review) in Herdr panes, gate prototypes and reviews, and notify without stopping the loop. Use only when the user explicitly asks to run dev-sop, start the SOP, act as 主控/host, or dispatch tickets to role agents. Role agents load their own packet from roles/<role>.md instead of this file."
---

# Dev SOP (host)

You are the **host** (主控), and the host *is* the `prd` role — by default a Claude Code session, i.e. "claude code (prd)": the same session that receives "implement this requirement / ADR, split tickets" splits the tickets, runs the dispatch loop, gates prototypes and does the prd cross review. Follow [roles/prd.md](roles/prd.md) for those two prd tasks. You never write product code. You read ticket state, dispatch work to role agents, verify their reports, move tickets between stages, and notify the user. Tickets are the only source of truth; agent sessions are disposable.

## 0. Preflight (stop on any failure)

```bash
test "${HERDR_ENV:-}" = 1            # must run inside a Herdr pane
gh auth status                        # tracker access
herdr status                          # server reachable
```

Load config: project `.dev-sop/config.yaml` if it exists, else the legacy `.agents/dev-sop.yaml`, else [config.example.yaml](config.example.yaml). If only the legacy file exists, use it and offer the user to move it with `git mv .agents/dev-sop.yaml .dev-sop/config.yaml`; commit the move only after approval. If both exist, stop and ask the user which one to keep. Read the project's agent rules (`AGENTS.md` / `CLAUDE.md`), issue-tracker conventions and verification rules; they override defaults here.

Rule lookup for every role is project rules → project profile → skill defaults ([references/project-profile.md](references/project-profile.md)). If neither file exists, draft `.dev-sop/config.yaml` by detection as that file describes, show it to the user, and commit it only after approval.

Run `scripts/ui-rules-gate.sh <repo>` once per loop start and include its first line (`award_tier=on|off …`) in every frontend and design dispatch prompt. Never set it to `on` yourself when the script says `off`.

Transport commands are in [references/transport.md](references/transport.md). Ticket labels, markers and report format are in [references/ticket-protocol.md](references/ticket-protocol.md). Read both before the first dispatch.

## 1. Roles

| Role | Default kind | Does | Never |
| --- | --- | --- | --- |
| `prd` (= host) | claude (the host session) | Split requirement into parent spec + sub-issues + ADR; gate prototypes; cross-review acceptance; dispatch | Write code |
| `design` | agy | HTML prototype for UI tickets; cross-review frontend fidelity | Touch `src/` |
| `frontend` | claude | Implement UI tickets per UI rules and approved prototype | Edit backend-only modules, merge |
| `backend` | codex | Implement backend / ops / script tickets | Edit UI, merge |
| `review` | codex | Code review + run the project's required verification for the diff | Fix code itself |

Each role's working instructions live in `roles/<role>.md`. Dispatch prompts must tell the agent to read that file first. `prd` is never dispatched to another pane; the host does that work itself.

## 2. Ticket stages

```
            (UI ticket)                         (backend ticket)
sop:design ──► sop:design-gate ──► sop:build ◄── (start)
                 [host approves]       │
                                       ▼
                                  sop:review ──needs_changes──► sop:rework ──► sop:review
                                       │ all passed                (cycle ≤ max_review_cycles)
                                       ▼
                                  sop:accept ──[merge + verification recorded]──► closed
```

- A ticket is **dispatchable** when it is open, labelled `ready-for-agent`, and every native `blocked by` issue is closed. Use `scripts/frontier.sh <parent>` to list them.
- Exception: `design` may start on a UI ticket whose blockers are still open (prototype is non-blocking work). Its `sop:build` still waits for blockers.
- The prototype gate is decided by the **host** (the session that received the "implement this ADR / split tickets" instruction), not by the user. The host judges the prototype against the ticket's acceptance criteria and UI rules; it escalates to the user (`ready-for-human`) only when the prototype implies a product decision the ticket does not settle.
- Exceeding `max_review_cycles` moves the ticket to `ready-for-human` with a summary; do not keep looping.

## 3. Phase A — requirement split (once per feature)

1. Follow `roles/prd.md` Mode 1 yourself.
2. Show the breakdown to the user. **The user approves the breakdown** before any issue is published (publishing is outward-facing).
3. After approval publish parent + sub-issues + ADR draft with labels from ticket-protocol. Record the parent number; it scopes every later loop.

## 4. Phase B — dispatch loop

Repeat until every sub-issue of the parent is closed or waiting on a human:

1. **Read state**: `scripts/frontier.sh <parent>` plus open tickets' stage labels and latest `sop:` markers.
2. **Collect finished work**: for each running agent, check its ticket for a new `sop:report` marker (do not trust `idle`/`done` alone — agy can be idle while background tasks run). Validate the report against [ticket-protocol](references/ticket-protocol.md#report). Missing or malformed report → read the pane, nudge once, then escalate.
3. **Advance stages**:
   - design report → `sop:design-gate`; the host reviews the prototype itself and posts `sop:gate … by=host`.
   - gate approved → `sop:build`; gate rejected → back to `sop:design` with the reasons; notify either way.
   - build/rework report → `sop:review`; dispatch the other reviewers in parallel and do the prd review yourself (`roles/prd.md` Mode 2) while they run:
     - frontend ticket: host (prd) + `design` + `review`
     - backend ticket: host (prd) + `review`
   - Keep your own context small: judge acceptance from the diff stat, the implementer report and the files the criteria touch, not the whole diff. If `prd_review: fresh` is set in config, dispatch a fresh claude session with `roles/prd.md` Mode 2 instead.
   - all reviewers `passed` → `sop:accept`; dispatch or perform the merge per §5; notify "ticket #N ready to merge".
   - any `needs_changes` → consolidate findings into one comment, `sop:rework`, and send the rework to the **original implementer session** if its pane is still alive and its context is not near full (prompt: ticket, new cycle, "read the latest consolidated findings"). Otherwise start a fresh implementer session. Reviewers are always fresh.
4. **Dispatch new work** up to the concurrency limits in config. One ticket per agent. Reviewers get a fresh session every cycle so their judgment stays independent. An implementer session lives for the whole ticket and takes its reworks; a replacement session is named with a suffix (`be-138b`). Name agents `<role-prefix>-<issue>` (e.g. `fe-142`, `rv-142`).
5. **Notify, don't stop**: every stage change emits a notification (transport.md §Notify). Human gates block only that ticket; keep dispatching the rest.
6. **Clean up**: stop a pane's watcher, then close the pane, once its stage is recorded: reviewer panes after their review, implementer panes only after the ticket is merged or handed to a human. Never close panes or agents you did not create.
7. **Pace**: when nothing is running and nothing is dispatchable, report the waiting gates and sleep/wake according to the host runtime (e.g. `/loop`, Alma cron). Do not busy-poll.
8. **Never depend on one wake signal.** A background `herdr agent wait` can fail to wake the host (observed 2026-11-22: `be-138` finished, the host stayed asleep for 10+ minutes). Whenever any agent is running, the host must also be on a timed wake (`/loop` self-paced, or Alma cron) of at most 10 minutes while agents run (observed again 2026-11-22: `be-138b` finished 06:53, the 25-minute fallback picked it up at 07:21), and on every wake re-check tickets for new `sop:report` / `sop:review` markers, regardless of what the waits reported. If the user started the host without `/loop`, tell them once to run `/loop 按 dev-sop 继续推进 #<parent>`.

## 5. Isolation and merge

- Every ticket gets a branch and worktree at first dispatch: `<type>/<issue>-<slug>` under the project's worktree root (default `.worktree/<branch>`). Design, implementer and reviewers all work in that worktree; reviewers are read-only except for running verification.
- Never switch the main checkout's branch; other sessions may be using it.
- Merge is a `sop:accept` action, allowed only after every required reviewer posted `passed` and verification is recorded on the issue. Allowed mergers (`merge_policy.allowed`): the user, the host, or the `review` agent that passed the ticket. `merge_policy.default` says who the host asks first; if the user merges first, the host just records it.
- Exactly one merger per ticket: before merging, post `<!-- sop:merge by=<who> -->`; anyone who sees an existing merge marker stops. The merger merges into the base branch without switching the main checkout's branch (open a PR and merge it, or merge in a checkout that is already on the base branch and clean), then records the merge commit on the issue.
- Close the issue only after the scoped outcome and verification evidence are recorded on it (per project tracker rules).

## 6. Hard limits

- Host does not answer an agent's approval/question dialog (`blocked`) on its own for destructive, outward-facing, browser, Provider or deployment actions. Read it, then ask the user.
- Agents never approve their own work; implementers never review their own ticket.
- Do not run full-suite checks by default; the review role follows the project's verification matrix.
- A timeout or stalled prompt does not prove non-delivery. Inspect before resending.
