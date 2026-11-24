# Transport

The SOP only needs six operations. Map them to whatever agent multiplexer the host runs in. Herdr is the reference implementation; `alma herdr …` is an equivalent wrapper when the host runs inside Alma.

| Operation | Herdr | Alma wrapper |
| --- | --- | --- |
| spawn | `herdr pane split --current --direction right --cwd <worktree> --no-focus` then `herdr agent start <name> --kind <kind> --pane <pane_id>` | `alma herdr new --cwd <worktree> --agent <kind> --title <name> "<task>"` |
| prompt | `herdr agent prompt <name> "<text>" --wait --timeout <ms>` | `alma herdr send --pane <pane> "<text>"` |
| wait | `herdr agent wait <name> --timeout <ms>` | `alma herdr follow --pane <pane> "<task>"` |
| read | `herdr agent read <name> --source recent-unwrapped --lines 200` | `alma herdr read --pane <pane> --lines 200` |
| notify | `herdr notification show "<title>" --body "<text>" --sound done` | `alma personal progress "<line>"` |
| close | `herdr pane close <pane_id>` (only panes the host created) | — |

## Spawn recipe (Herdr)

```bash
# first dispatch of the ticket only — see "Worktree setup" below
git -C <repo> worktree add <worktree_root>/<branch> -b <branch> <base_branch>
PANE=$(herdr pane split --current --direction right --cwd "<repo>/<worktree_root>/<branch>" --no-focus | python3 -c 'import json,sys; print(json.load(sys.stdin)["result"]["pane"]["pane_id"])')
herdr agent start fe-142 --kind claude --pane "$PANE" -- <roles.frontend.launch_args>
herdr agent prompt fe-142 "$(cat <<'EOF'
Role: frontend. Read ~/.agents/skills/dev-sop/roles/frontend.md and follow it.
Ticket: #142 (parent #135). Branch: feat/142-like-reading. Cycle: 1.
award_tier=off reason=project-ui-rules
EOF
)" --timeout 30000
```

Keep the dispatch prompt short: role file path, ticket number, branch, cycle. The agent fetches everything else from the ticket.

**Confirm delivery, not just state.** `working` only means the pane is busy; a startup dialog (codex update, agy trust) can eat the prompt while herdr still reports `working` (observed 2026-11-22: rv-141 and another codex reviewer showed `working`, ran nothing and never posted a review).

1. Before prompting: `herdr agent read <name> --source visible --lines 30` and check the agent's input box is showing, with no dialog. Dismiss known dialogs (table below) first.
2. After prompting: read the pane again and confirm the dispatch text (e.g. `Ticket: #142`) appears in the conversation and the agent has started a tool call. Only then post the `sop:dispatch` marker / count the dispatch.
3. Not visible within ~60 s → read the screen, clear the dialog, resend once. Never resend blindly; check first that it was not already delivered.
4. On every loop wake, an agent dispatched > 15 min ago with no `sop:report`/`sop:review` and an idle screen counts as a stalled dispatch: inspect its pane, don't assume it is still thinking.

## Worktree setup

A fresh worktree has no dependencies and none of the git-ignored local config, so verification would fail. After `worktree add`, run the profile's `worktree_setup` steps; default for a Node repo:

```bash
cd <worktree>
<package_manager> install --frozen-lockfile          # pnpm uses its shared store; fast
for f in <repo>/.env <repo>/.env.*.local <repo>/.env.local; do   # link, never copy, local env files
  [ -f "$f" ] && ln -sfn "$f" "./$(basename "$f")"
done
```

Never link `*.production*` / `*.staging*` credentials into a worktree unless the profile lists them.

## Launch args

Dispatched agents run unattended, so their permission mode decides whether they stall on prompts. Pass `roles.<role>.launch_args` after `--` on `agent start`. Requirements for every implementer and reviewer:

- write inside its worktree **and** the main repo's `.git` (a worktree's commits are written to `<repo>/.git/worktrees/…`);
- network for `gh` (comments, labels, PR merge).

Codex's `workspace-write` sandbox blocks both (see findings below), so codex roles run with `--yolo -c check_for_update_on_startup=false` (the second flag stops the startup update prompt, which otherwise swallows the dispatch prompt); agy runs with `--dangerously-skip-permissions --add-dir ~/.agents/skills`; claude runs with `--permission-mode auto`. Role files and review are the guardrails.

## Known startup and runtime dialogs (smoke test 2026-11-22)

| Agent | Dialog | Host action |
| --- | --- | --- |
| codex | "Update available" on start | Prevented by `-c check_for_update_on_startup=false`; if it still appears, choose *Skip* (`down enter`) and resend the prompt. Never update from the loop |
| agy | "Do you trust the contents of this project?" on every new worktree | Accept only for worktrees under the project's `worktree_root`; anything else → user |
| agy | "Allow access to this file? (outside workspace)" for skill/role files | Avoid with `--add-dir ~/.agents/skills`; if it still appears, allow once (option 1), never "always" |
| agy | "Run this command?" for `gh` / `git` | Covered by launch args; otherwise allow once for routine `gh`/`git` in the ticket worktree |

**Herdr reports agy as `done` while one of these dialogs is open.** For agy, always `read --source visible` before trusting `done`/`idle`.

Other findings:

- `gh` inside Codex's `workspace-write` sandbox fails with HTTP 401 (keychain token not readable) and `git commit` fails on `.git/worktrees/<name>/index.lock` even with `--add-dir <repo>/.git`. Codex must not run in that sandbox for SOP roles.
- A worktree without dependencies fails the pre-commit hook (`lint-staged` not found). `worktree_setup` is mandatory, not optional. The hook installer's `ENOTDIR … .git/hooks` error in a worktree is harmless; hooks come from the main repo.
- `gh issue view <N> --json blockedBy,subIssues` reads relationships directly.
- `agent prompt` without `--wait` once printed nothing and the text never reached the agent. Always send with `--wait` (or follow with `agent wait --until working`), and confirm `working` was observed before counting the dispatch.
- Never start a *new* agent in an old pane: its scrollback still holds earlier `SOP-DONE` lines and screen matching gives false completions. The only reuse is an implementer session taking its own ticket's rework; match `SOP-DONE #<N> <role> … cycle=<C>` for the current cycle, and confirm through the ticket's `sop:report … cycle=<C>` marker.
- codex shows "Update available" on every start while an update exists, and it swallows whatever prompt is sent first. Launch with `-c check_for_update_on_startup=false`.

## Layout

Avoid unusably narrow panes. When more than two agents run, put them in a dedicated tab: `herdr tab create` once, then split inside it. Parse IDs from JSON; never guess.

## Waiting for several agents

Run one `herdr agent wait <name>` per agent as background jobs (or the host runtime's background tool), and act on whichever finishes first. After any wait returns, confirm completion through the ticket marker, not the agent state.

- **Never pass `--until idle`.** A finished agent the user has not looked at reports `done`, not `idle`, so `--until idle` never matches; wrapped in a retry loop it spins forever and the host is never woken (observed 2026-11-22: five watcher loops for `be-138`…`rv-138b` still running hours after those agents finished). Omit `--until` (matches idle, done or blocked).
- Every watcher loop must exit on `agent_not_found` (pane closed) and have an overall deadline; never `until … do sleep; done` without one.
- Kill a ticket's watcher when its stage is recorded, before closing the pane.

```bash
deadline=$((SECONDS+3600))
while [ $SECONDS -lt $deadline ]; do
  out=$(herdr agent wait be-140 --timeout 300000 2>&1); rc=$?
  echo "$out" | grep -q agent_not_found && { echo GONE; break; }
  [ $rc -eq 0 ] && { herdr agent read be-140 --source recent-unwrapped --lines 40 | grep "SOP-DONE #140" && break; }
done
```

## States

- `working`: leave it.
- `idle` / `done`: check ticket for `sop:report`/`sop:review`; if absent, `read` the pane and nudge once.
- `blocked`: read the dialog; answer only routine, reversible confirmations. Anything destructive or outward-facing goes to the user.
- `unknown`: read the pane before deciding.
