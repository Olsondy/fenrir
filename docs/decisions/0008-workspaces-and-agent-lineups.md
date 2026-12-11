# ADR 0008: Workspaces, each with its own agent lineup

- Status: proposed
- Date: 2026-12-11
- Amends: [ADR 0006](0006-project-config-in-fenrir-dir.md) (one set of roles per project), [ADR 0007](0007-board-role-model-config.md) (the board's one write), [ADR 0004](0004-lite-and-board-no-full-mode.md) ("a local, read-only view")

## Context

A project has one `.fenrir/config.yaml` with one set of `roles`, plus two pointers into it, `plan_partner` and `review.role` (ADR 0006). So a project has exactly one lineup: one choice of which agent writes the second plan, which takes task cards and which reviews. The worker role is not named in config at all; the host picks `--role worker` by convention.

People run different agent CLIs on different machines. One has Claude Code and Codex, another also has Antigravity. A lineup written for one machine does not run on the next, and trying another lineup means editing the shared file and editing it back.

The board already shows each attempt's role, vendor and model, and may set a role's model (ADR 0007). It is a Preact app (ADR 0005), so forms to compose a lineup fit the page. What it cannot do is hold more than one lineup, or say which lineup a run used: `run.json` records role, kind and model per attempt, not the lineup.

ADR 0004 rejected rebuilding a self-hosted agent platform (server, database, web workspace, per-role agents in containers). A workspace in this ADR is a file, not such a platform; the decision below keeps every limit of ADR 0004 except the board's new writes.

## Decision

### 1. A workspace is one named lineup

- A **workspace** has an id, a display name, a description and one **lineup**. Workspaces and lineups are one to one; reuse is "copy as a new workspace".
- A lineup is a set of roles (same shape as today: `packet` or `instructions`, `kind`, `model`, `launch_args`) and the **slots** of the lite flow that roles fill:
  - `plan_partner`: writes the independent second plan;
  - `worker`: takes task cards (new: today's convention becomes config);
  - `review`: `role` and `max_cycles` (1 or 2).
- The lite flow itself does not change. A lineup chooses who does each slot, not which steps run. Changing the flow (skipping the partner, parallel reviewers, several workers) needs its own decision.
- One repository only. Workspaces are not a way to work on several repositories.

### 2. Files

```text
.fenrir/
  config.yaml            # shared: agents, verification, skills, default_workspace
  workspaces/
    <id>.yaml            # one file per workspace
  roles/                 # unchanged
  runs/                  # unchanged; also holds the local default-workspace pointer
```

```yaml
# .fenrir/workspaces/cross-vendor.yaml
name: Cross-vendor review
description: agy writes the second plan, codex takes task cards, claude reviews
roles:
  planner: { packet: plan-partner, kind: agy, launch_args: [] }
  worker: { packet: worker, kind: codex, launch_args: [--sandbox, workspace-write] }
  reviewer: { packet: reviewer, kind: claude, launch_args: [--permission-mode, plan] }
slots:
  plan_partner: planner
  worker: worker
  review: { role: reviewer, max_cycles: 2 }
```

- The file name is the id, under the existing id rule.
- Roles are validated by the existing role schema. Every slot names a role in the same file. Role names are unique within a workspace only.
- `config.yaml` keeps what describes the repository and the machine: `agents`, `verification`, `skills`. It gains an optional `default_workspace`.
- An invalid workspace file disables that workspace only; the others and the board keep working.
- Whether `.fenrir/workspaces/` is committed is the project's choice; fenrir writes no ignore rules (ADR 0003).

### 3. The default workspace

- `default_workspace` in `config.yaml` is the repository's shared default. Without it, the workspace named `default` is used, or the only workspace when there is one.
- A machine may choose its own default in `.fenrir/runs/default-workspace`, beside the `current-run` pointer. It is local state and wins over the shared default. Everyone can share the same workspace files and each machine picks one whose agent CLIs it has.

### 4. Runs bind to a workspace

- A run binds to one workspace when it starts: `fenrir mark --run <id> plan --workspace <ws>`, or the first `fenrir dispatch --workspace <ws>` of a run. Without `--workspace`, the default applies.
- `run.json` records `workspace`; `agent.dispatched` events record it too.
- Every later `dispatch` of that run resolves `--role` in the run's workspace. A role that workspace does not have is an error that lists its roles.
- A run cannot change workspace. Passing a different `--workspace` to a bound run is an error; start a new run instead.
- Runs without `workspace` (recorded before this ADR) count as `default`.
- As today, a config change takes effect at the next dispatch or resume; running agents are not affected.
- Runs in different workspaces may be active at the same time. The host passes `--run` on every command; one agent per worktree still holds. Commands without `--run` still use the single `current-run` pointer.

### 5. CLI

- `fenrir workspace list` and `fenrir workspace show <id>`: read-only, slots included.
- `fenrir doctor [--workspace <id>]` checks each workspace (agent CLIs, auth, role files) and reports which ones this machine cannot run.
- `fenrir setup` writes `.fenrir/workspaces/default.yaml` in a new project. In a project with top-level roles it drafts the move (§7) and writes it after the user confirms.
- The `fenrir` skill names the workspace and its slots in the plan, binds it at `mark plan`, and dispatches by slot instead of by role-name convention.

### 6. The board

Reading:

- A workspace switcher in the top bar of the tracking home: "All" and each workspace, the default marked. It filters run cards; GitHub issues that no run has picked up show in every workspace. The choice lives in the URL hash (`#ws=<id>`) and writes nothing.
- A workspaces page (`#workspaces`): one card per workspace with its slots (role, kind, model, review cycles), active and finished run counts, and whether this machine can run it. Availability comes from the probe `fenrir setup` and `doctor` already use (agent version and auth), cached per server start with a re-check button.
- Each workspace card has a copy button for a one-line instruction to give the host ("run #12 in workspace cross-vendor").
- A run page shows its workspace. The dock's role models list the run's workspace.
- A static snapshot (`--out`) carries the workspaces and each run's workspace, read-only.

Writing. The board may now:

- create a workspace, as a copy of another or of the lineup `fenrir setup` would draft for this machine;
- replace a workspace's lineup (name, description, roles, slots, cycles);
- delete a workspace file, refused while the workspace has an active run; its finished runs stay listed as from a deleted workspace;
- set this machine's default workspace;
- set a role's model, now in the workspace file (ADR 0007's write, retargeted).

Routes, all under ADR 0007's request checks (loopback Host, same Origin, the page token, JSON, 4 KiB, a hash of the file last read):

| Route | Effect |
| --- | --- |
| `POST /api/workspaces` | create, from a named source |
| `PUT /api/workspaces/<id>` | replace one workspace file |
| `DELETE /api/workspaces/<id>` | delete one workspace file |
| `PATCH /api/workspaces/<id>/roles/<role>/model` | set or clear a model; replaces `/api/config/roles/<role>/model` |
| `PUT /api/default-workspace` | write this machine's pointer |

Limits:

- The board writes only workspace files and the local default pointer. It never writes other config keys, role packet files, run state or Git ignore rules.
- While a workspace has an active run, the board may change role models only, not slots, kinds, roles or launch args, so a run never changes hands midway.
- It still never dispatches, starts, stops or resumes an agent (ADR 0004).
- Launch args are editable. A new workspace never pre-fills a flag that bypasses an agent's sandbox. Saving a known bypass flag (for example `--dangerously-skip-permissions`, `--dangerously-bypass-approvals-and-sandbox`, `--yolo`) needs a separate confirmation naming the flag. Changing a role's kind resets its launch args to what `fenrir setup` drafts for that kind.
- The editor warns, without blocking, when the reviewer's vendor equals the worker's, or the plan partner's equals the host's.

### 7. Migration

- A `config.yaml` (or legacy `.agents/fenrir.yaml`) with top-level `roles`, `plan_partner` and `review` is read as the workspace `default`. Its worker slot is the role named `worker`; without one, the config must name it.
- Top-level roles and `workspaces/default.yaml` together are an error, as two config files are today.
- Top-level roles and other workspace files may coexist. The board offers only model changes on the top-level `default` and points to `fenrir setup` to move it.

## Consequences

- One repository can hold several lineups, and each person runs the ones their machine supports. Runs say which lineup they used.
- The board writes more than one field. Each write is bounded to a workspace file or the local pointer, and tests must check every rejection and that no route writes anything else.
- A committed workspace file shows up as a diff when edited on the board, like any edit.
- The skill's dispatch instructions change from role names to slots. Hosts on older skills keep working on `default` through the legacy read.
- `verification` stays shared; a lineup cannot change what "verified" means.
- Reversing this means moving roles back into `config.yaml` in every project that adopted it.

## Alternatives considered

- **A library of lineups that workspaces reference.** Rejected for now: a second level of reference, and delete checks, for reuse that copying already gives.
- **Several lineups inside `config.yaml`.** Rejected: every board write would rewrite the shared file, and adding or removing a lineup would be a diff in the middle of it.
- **Lineup as a per-run flag only (`dispatch --role-from <file>`).** Rejected: nothing on the board to compose or compare, and nothing records the choice.
- **Let the board start a run in a chosen workspace.** Rejected: that is the dispatcher ADR 0004 rules out. The board offers a copyable instruction for the host instead.
- **Keep launch args read-only on the board.** Possible and safer; rejected because changing a role's kind needs new args, and a forced trip to the editor for that defeats composing on the board.
