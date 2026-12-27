# ADR 0017: A role names its agent's directory itself

- Status: accepted
- Date: 2026-12-27
- Amends: [ADR 0011](0011-account-per-role.md) (replaces the named homes and the computer's file; its rules for a resume stay), [ADR 0007](0007-board-role-model-config.md) (the board no longer changes it)

## Context

ADR 0011 let a role name a home, whose path stood in `~/.fenrir/homes.yaml`. In use this was hard to follow: `home: worker` explains neither what a home is nor where the name comes from, and one setting needed two files.

The reasons for the second file do not hold up:

- a path that starts with `~/` is the same on every computer;
- a cloned repository can already choose the agent's launch arguments, so keeping a path out of its configuration protects little.

## Decision

- **The role holds the path,** in a field named after the vendor's own variable: `codex_home` sets `CODEX_HOME`, `claude_config_dir` sets `CLAUDE_CONFIG_DIR`. A field of another vendor is an error.
- **The path starts with `~/` or is absolute.** A relative path is an error, so that a directory inside the project is not used by accident. An absolute path of another system keeps the configuration valid; the role's dispatch is refused and `fenrir doctor` fails.
- **`~/.fenrir/homes.yaml` and `home` are gone.** A role that still has `home` gets an error that names the new fields. They were part of 0.1.0 for one day, so there is no transition.
- **A missing login is a warning.** The directory's own settings can choose a provider that needs none, and fenrir does not read them. A missing directory still fails.
- **The board shows the directory's name** and does not change it. Status, events and errors show the name too, not the path.

## Consequences

- One file and one line give a worker its own sessions, settings and login.
- A path used by several projects is written in each of them.
- Changing the account is an edit of the configuration, no longer a click on the board.
- A run started before this change resumes in the directory it recorded.

## Alternatives considered

- **Keep the names and choose a clearer key,** such as `agent_home`. Rejected: the second file stays.
- **One key for all vendors.** Rejected: the vendors' own names can be looked up in their documentation.
- **Accept a path or a name.** Rejected: two forms for one setting, and the file stays.
