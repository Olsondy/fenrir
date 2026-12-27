# ADR 0006: Project configuration lives in `.fenrir/`, role packets come from the installed package

- Status: accepted; amended by [ADR 0011](0011-account-per-role.md) (homes are defined per computer, outside the project), which [ADR 0017](0017-agent-directory-in-the-role.md) takes back; [ADR 0016](0016-codex-worker-full-access.md) (the drafted worker has no sandbox)
- Date: 2026-12-10
- Amends: [ADR 0001](0001-headless-multi-vendor-lite-mode.md) (configuration path), [ADR 0003](0003-project-owns-run-directory-tracking.md) (what `.fenrir/` holds)

## Context

A project using fenrir holds three kinds of files today, in two places:

- `.agents/fenrir.yaml`, the project's configuration (roles, agent kinds, models, launch args, verification);
- `.agents/fenrir/roles/*.md`, copies of the skill's role packets, made by the host when it drafts a configuration;
- `.fenrir/`, run state: `runs/` and the `current-run` pointer.

Two problems follow:

- **fenrir's files are split across two directories.** `.agents/` is shared with other tools.
  - `.agents/skills/` is where skills are installed, for one user or for one project. Agents scan it for skills.
  - So fenrir's configuration does not belong there, and a separate `.agents/fenrir/` is a second fenrir directory beside `.fenrir/`.
- **The role copies go stale.** #41 makes the npm package ship the skills, and `fenrir setup` updates the installed skill on every upgrade. A project's copied role packets do not change with it, so after an upgrade the host's skill and the agents' role packets can disagree. A project that never edited its packets still pays this cost.

## Decision

- **One directory for a project.** Everything fenrir reads or writes in a project is under `<project>/.fenrir/`:

  ```text
  .fenrir/
    config.yaml   # written by people; fenrir only reads it
    roles/        # optional: role packets the project changed
    runs/         # written by fenrir: run directories and the current-run pointer
  ```

- **All run state is under `.fenrir/runs/`.** The `current-run` pointer moves there too. A project that shares its configuration but not its runs ignores the one path `.fenrir/runs/`.
- **Committing stays the project's choice.** Whether any of `.fenrir/` is committed is decided in the project's own ignore rules; fenrir writes none (ADR 0003 unchanged).
  - `docs/cli.md` states what each part holds.
  - It also states that ignoring all of `.fenrir/` keeps the configuration local to one machine.
- **Role packets come from the installed package by default.** A role names a built-in packet (`plan-partner`, `worker`, `reviewer`) or a project file:
  - with a built-in packet, `dispatch` reads it from the installed fenrir package, so packets update with the package;
  - with a project file, the project owns the packet. It goes under `.fenrir/roles/`, and fenrir never overwrites it.
- **`fenrir doctor` reports:**
  - a project role file that differs from the built-in packet of the same name, so the owner can decide whether to keep their edits;
  - a configuration still at the old path;
  - a missing configuration, naming `.fenrir/config.yaml`.
- **Migration:**
  - For a transition period, the CLI still reads `.agents/fenrir.yaml` when `.fenrir/config.yaml` is absent, and `doctor` warns.
  - Having both files is an error.
  - A `current-run` pointer at the old place is still read.
  - Paths in the configuration stay project-relative.
- **A project without configuration can start from the CLI alone.**
  - `fenrir setup` in such a project detects the agent CLIs installed on the machine and drafts `.fenrir/config.yaml` with built-in packets.
  - It shows the draft and writes it only after the user confirms. Launch args are written out explicitly, as in the example configuration, and never bypass an agent's permission sandbox.
  - The skill's host does the same when it finds no configuration. It copies a packet into the project only when the user wants to change it.
- **Run history is not carried across machines.** A collaborator who clones a project without `.fenrir/` continues from what Git and GitHub hold: branches, PRs and issues. The board's requirement list comes from GitHub issues. Other machines' runs are not shown, and their agent sessions cannot be resumed.

## Consequences

- fenrir has one directory per project, and `.agents/` holds nothing of fenrir's.
- Upgrading fenrir updates the role packets of every project that uses built-in packets. No copies have to be refreshed.
- **One more config shape:** a role refers to its instructions either by built-in name or by project path. The schema and `docs/cli.md` must describe both.
- **Ignoring the whole directory changes meaning.** A project that ignores all of `.fenrir/` now keeps its configuration local too. To share the configuration, the project ignores `.fenrir/runs/` instead. That is the owner's change to make. A clone without configuration gets started with `fenrir setup`; each machine may then choose different agents.
- **Existing projects keep working** during the transition and are told to move their files. Projects with edited role copies move them to `.fenrir/roles/` and keep them.
- **Reversing it is expensive.** Moving the configuration again breaks every project's configuration path, which is why this is an ADR.
