# ADR 0011: A role names the account it runs with; the paths stay on the computer

- Status: accepted; amended by [ADR 0017](0017-agent-directory-in-the-role.md) (the role holds the path; no named homes, no `~/.fenrir/homes.yaml`)
- Date: 2026-12-25
- Issue: [#80](https://github.com/Olsondy/fenrir/issues/80)
- Amends: [ADR 0006](0006-project-config-in-fenrir-dir.md) (one more configuration file, outside the project), [ADR 0007](0007-board-role-model-config.md) (the board may also set a role's `home`)

## Context

An agent CLI keeps its login, settings and sessions in one directory, its *home*. An environment variable moves it: `CODEX_HOME` for Codex, `CLAUDE_CONFIG_DIR` for Claude Code. Someone with two accounts of one vendor has two homes.

Until now the variable had to be set in the shell that starts the run. It then applied to every role of the vendor, and was easily forgotten.

Three facts shape the design:

- the path of a home differs per computer, while `.fenrir/config.yaml` may be shared in a repository;
- a vendor session lives in the home it was started in;
- Codex refuses to resume a session under another provider id than the one it has recorded for it.

## Decision

- **A role names a home.** `roles.<role>.home: <name>`, for Codex and Claude Code roles. fenrir sets the vendor's variable for that agent's process only. Without `home` nothing changes: fenrir passes its own environment on.
- **Names and paths are defined per computer,** in `~/.fenrir/homes.yaml`. The project file holds only the name. A name that this computer does not define keeps the configuration valid; the dispatch of that role is refused, and `fenrir doctor` fails.
- **A resume stays in its home.** Each agent's record keeps the name, the path and the Codex provider id it was started with. A later change of the role or of the homes file does not move an open session.
- **A resume that must fail becomes a new session.** fenrir checks before the start whether the recorded directory is gone or the provider id has changed. It then starts a new vendor session as the agent's next attempt, in the role's present home, and gives it the agent's earlier prompts and replies.
- **The same on request.** `fenrir dispatch --resume <agent> --new-session` moves open work to the role's present account, for example when the first one has reached its limit.
- **Only names are shown.** `status`, the board, its export, the events and `doctor` show a home's name, never its path. The path is in `run.json`, which already holds absolute paths and is not served.
- **fenrir reads nothing inside a home.** It checks that the directory exists, asks the CLI for its login status, and on Windows looks for the marker of Codex's sandbox setup.
- **The board may set or clear `roles.<role>.home`,** under the checks of ADR 0007. It offers the names this computer defines and takes no free text.
- **A provider needs no setting of its own.** `launch_args` already choose it per role.

## Consequences

- Two roles of one vendor can use two accounts in one run.
- Another computer has to define a name before it can dispatch a role that uses it.
- A home is more than a login: the CLI's settings, user-level instructions and sessions are in it too. A role in another home runs with those.
- A new session costs tokens for the hand-over text, and has only what the messages say, not what the first session read or tried.
- A gateway that changes the provider id in Codex's own records stays undetected, because fenrir does not read them. The documentation asks for a provider id of one's own; `--new-session` continues the work when it has happened.
- Nothing switches accounts by itself when a limit is reached.

## Alternatives considered

- **A general `env` map per role.** Rejected: it covers more, but invites secrets into a file that may be committed, and fenrir could neither check an entry nor know what it means for a resume.
- **Paths in `.fenrir/config.yaml`,** alone or merged with the computer's file. Rejected: paths of one computer would be committed, two sources need a rule of precedence, and a cloned repository could point an agent at a directory it brings along.
- **An undefined name makes the configuration invalid.** Rejected: the board and `doctor` would stop working for everyone who shares the file without having that home.
- **Record only the name for a resume.** Rejected: when the path behind the name changes, the resume would look in the wrong home.
- **Follow the role's setting on a resume.** Rejected: the session does not exist in the other home.
- **A home for the managed host.** Left out for now. The host's environment reaches the agents it dispatches, but not the queued ones, which the supervisor starts; a role without `home` would then run with one account or the other. Changing the account also ends the host's conversation.
- **Antigravity.** Left out: no variable that moves its home is known.
