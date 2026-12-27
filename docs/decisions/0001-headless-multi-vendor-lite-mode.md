# ADR 0001: Vendor-neutral fenrir, starting with a headless "lite" mode

- Status: accepted; run directory tracking amended by [ADR 0003](0003-project-owns-run-directory-tracking.md); full mode dropped by [ADR 0004](0004-lite-and-board-no-full-mode.md); split of work between host and worker changed, see [note 0006](../notes/0006-worker-share.md); the drafted Codex worker runs without a sandbox, see [ADR 0016](0016-codex-worker-full-access.md)
- Date: 2026-11-24

## Context

`skills/dev-sop-herdr` is a working multi-agent SOP: a Claude Code host (the `prd` role) splits a requirement into GitHub Issues with blocking edges and dispatches them to role agents (agy design, Claude frontend, Codex backend and review) running in Herdr panes. One real feature (six tickets, three merged PRs) ran through it end to end.

That run showed two things.

1. **Cross-vendor review pays off.** A Codex reviewer caught a stale WAV assertion in a test that the Codex implementer and the Claude host had both missed.
2. **Driving interactive TUIs is the weak point.** About 30 minutes of agent work took 2 h 19 min wall clock. Almost all of the gap came from transport bugs, not from the method:
   - a background `herdr agent wait --until idle` never matched, because finished agents report `done`, so the host was only woken by a 25-minute fallback timer;
   - a Codex "update available" dialog swallowed a dispatch prompt while Herdr still reported `working`;
   - completion was detected by scraping the screen for a `SOP-DONE` line.

The first version is also bound to one platform: Herdr, GitHub Issues, and exactly three agent kinds in five fixed roles.

The goal is an open-source workflow that people who already pay for several vendors' agents can use to let each vendor do what it is best at, without Herdr.

## Decision

### Repository

- One repository, `fenrir`, holds both versions. MIT license.
- `skills/dev-sop-herdr/` is the first version, frozen: bug fixes only. It is installed as `dev-sop`, so existing usage does not change.
- `skills/fenrir/` is the new skill; `cli/` is the `fenrir` CLI.
- The repo is the source of truth for every skill. `install.sh` copies skills into `~/.agents/skills` and shows a diff before overwriting a copy that differs. Installed copies are never edited directly.

### Runtime: headless agents instead of TUI panes

Agents run through their non-interactive modes, which every supported CLI already provides:

| Agent | Run | Structured output | Continue a session |
| --- | --- | --- | --- |
| Claude Code | `claude -p` | `--output-format json` / `stream-json` | `--resume <id>` |
| Codex | `codex exec` | `--json`, `-o <file>` | `codex exec resume <id>` |
| Antigravity (Gemini) | `agy -p` | `--output-format json`, `--json-schema` | `--conversation <id>` |

Consequences:

- The prompt is a process argument, so no dialog can swallow it.
- Process exit means "done", so there is no state polling and no screen scraping.
- A rework continues the implementer's own session, which keeps its context and prompt cache.

Each agent kind is one **adapter**. An adapter defines how to build the command line, where the session id comes from, and how to read success and the final message. Adding a vendor means adding an adapter. Live output is streamed to a log file, so a person can still watch an agent work. Herdr or tmux may later become optional viewers, but nothing depends on them.

### Host and CLI split

- The **host** is an LLM session, by default Claude Code with the `fenrir` skill. It does judgment work: understand the requirement, write and merge plans, define interfaces and acceptance criteria, write the code it owns, consolidate review findings, and decide what to escalate to the user.
- The **CLI** does the mechanical work deterministically, so the host never improvises shell loops:
  - `fenrir dispatch`: create the worktree, start the agent through its adapter, record the session;
  - `fenrir watch`: block until any running agent exits, then print one event;
  - `fenrir status`: show the current run state;
  - `fenrir doctor`: check that agent CLIs, auth, declared skills and config are present.

  The CLI is TypeScript on Node 22, published as `@olsondy/fenrir` with the command `fenrir`.

### Two modes

- **lite**: one requirement runs as one linear thread, with no tickets.
  1. The host and a second vendor each write a plan **independently**; the second vendor never sees the host's draft. The host merges them, records which points came from whom and why the rest was rejected, and puts unresolved disagreements to the user, who signs off.
  2. The host writes the frontend and small changes itself. Self-contained backend work with a fixed interface goes to a Codex worker through a **task card**: interface, acceptance criteria, and every sibling place that must change in step.
  3. A different vendor reviews (Codex by default), at most 2 cycles. Then CI runs, then the merge.
- **full**: the ticket workflow of the first version, with GitHub Issues, blocking edges, parallel role agents, and a host that only dispatches. It reuses the first version's ticket protocol on the new runtime.

The host picks the mode by size: one or two non-blocking changes go to lite, anything else to full. The plan states the chosen mode and the user may override it.

### Shared state

Agents never share conversations; they share files.

- In lite, a run directory `<project>/.fenrir/runs/<id>/` holds the plans, the merged plan and sign-off, task cards, worker receipts and reviews. It lives in the project's main checkout, so it survives worktree removal. `runs.track` in config decides whether it is committed: the default `false` adds it to `.git/info/exclude`; `true` commits it on the feature branch. The PR description carries the plan summary and review record.
- In full, GitHub Issues are the source of truth, as in the first version.

### Safety defaults

- Worker agents stay inside their CLI's sandbox and only edit files in their worktree. The host installs dependencies, commits, pushes and opens PRs. This removes the first version's need for `--yolo`.
- The CLI ships no default that bypasses a permission sandbox. Launch arguments are explicit per role in `.agents/fenrir.yaml`.

### Quality mechanisms

- **Correction becomes a guard.** When a review returns a finding or the user corrects something, the PR that fixes it also prevents the whole class:
  - a mechanical check (type, lint or guard test) whose error message says how to fix it;
  - or, failing that, a structural change that makes the wrong form impossible to write;
  - or, only if neither is possible, a written rule with the reason it could not be a check.

  Existing violations become debt that may only shrink.
- A new repository's first PR adds CI that runs type checks and tests before every merge.

### Configuration and skills

- Per-project config lives in `.agents/fenrir.yaml`. It covers roles (name, instructions, agent kind, launch args), the plan partner, review cycles, verification commands, run tracking and optional skills.
- Core flows never depend on third-party skills. Optional skills (for example `to-tickets`) are declared with their source, checked by `fenrir doctor`, and replaced by built-in instructions when missing; the report says which one was used.
- A sanitized host rules example (ask-first list, finish-and-verify, change-everything-together) ships with the skill. Personal tone and machine-specific setup stay in each user's own global rules.

### Documentation

Skills, role packets and docs are in English. `README.zh-CN.md` is the Chinese entry point. Role packets state rules only; incident history lives in ADRs and notes.

## Scope of the first milestone (MVP)

- `fenrir` CLI with `dispatch`, `watch`, `status`, `doctor`.
- Adapters for Claude Code, Codex and Antigravity.
- `skills/fenrir` host skill and role packets for **lite** mode only.
- CI on this repository from the first CLI PR.

Out of scope: full mode on the new runtime, deploy and post-deploy verification hooks, non-GitHub trackers, and viewers (Herdr or tmux).

## Acceptance

In this repository, a lite requirement runs on the new runtime with no human input except plan sign-off:

1. Claude and Gemini each produce an independent plan; the host merges them with an adoption record; the user signs off.
2. Backend work goes to Codex through a task card. Codex only edits inside its sandbox; the host commits and pushes.
3. Codex reviews. At least one `needs_changes → fix → passed` cycle happens, and one finding is turned into a mechanical check.
4. The PR passes CI before it merges.
5. Every step is picked up within 1 minute of the previous one finishing; total idle time between steps is a few minutes at most, so wall clock stays close to actual agent work time.
6. Swapping the agent kinds of two roles needs a config change only.

## Delivery

The MVP is built with `dev-sop` (the first version) on this repository's own GitHub Issues. Once the lite MVP merges, later work, starting with full mode, runs on fenrir itself. Both runs are compared on stability and wall-clock time against actual agent work time.

## Consequences

- Watching agents live becomes a log tail instead of a pane. Optional viewers can come later.
- Each vendor's CLI flags, output format and exit codes change between versions. Every adapter carries a smoke test, and `fenrir doctor` reports version drift.
- The host in lite mode writes code, so its context grows on long requirements. Large requirements go to full mode, where the host only dispatches.
