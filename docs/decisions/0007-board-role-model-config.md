# ADR 0007: The board may set a role's model

- Status: accepted; the one write extended by [ADR 0008](0008-workspaces-and-agent-lineups.md) (workspace files, the model write moves into them)
- Date: 2026-12-11
- Amends: [ADR 0004](0004-lite-and-board-no-full-mode.md) ("a local, read-only view"), [ADR 0002](0002-observable-workflow-board.md) (the board serves GET only)

## Context

ADR 0002 made `fenrir board` a read-only page, and ADR 0004 kept it that way: a view, not a work queue or dispatcher.

Since then the board shows the model every agent attempt ran with (#33). The user picks models per role, and today does it by editing the configuration file by hand. That edit has these properties:

- it is one field, `roles.<role>.model`;
- it is reversible;
- it is read only when a role is next dispatched or resumed.

Making it from the page the user is already watching saves a trip to the editor. It does not give the board any control over runs.

A writable local page is also a target. Any web page the user opens can send requests to `127.0.0.1`, and a browser lets a page post JSON cross-origin without asking. The write therefore needs its own checks, beyond the loopback binding and the Host check that protect the read routes.

## Decision

- **The one write.** The board may set or clear `roles.<role>.model` in the configuration file in use: `.fenrir/config.yaml`, or the legacy `.agents/fenrir.yaml`, which is edited in place. The board writes nothing else:
  - no other configuration field, role, or file;
  - no run state, and no state lock;
  - no Git ignore rules.

  It never dispatches, starts, stops or resumes an agent. The change takes effect when the role is next dispatched or resumed.
- **The route.** The write is `PATCH /api/config/roles/<role>/model`, the only route that accepts a method other than GET and HEAD.
- **Request checks.** A request must pass all of these:
  - the loopback Host check;
  - an `Origin` header equal to the board's own origin;
  - a token that the server generates at start and embeds only in the page it serves;
  - a JSON content type and a 4 KiB body limit;
  - a hash of the file it last read. A file edited since then is a conflict, and the page reloads it.
- **The edit.** It changes that one YAML node; comments and every other key are kept. The whole file is validated again before an atomic replace.
- **Candidates and free text.** The model list offered is the configuration's per-vendor `agents.<kind>.models`, plus the models this project's runs used, plus free text. Vendor CLIs have no reliable way to list their models.
- **Read-only cases.**
  - A role whose model is set in `launch_args` is shown but not editable.
  - A page rendered as a static snapshot carries no token and shows models read-only.
- **The rest of ADR 0004 stands.** The board is not a work queue or a dispatcher. Any further write needs its own ADR.

## Consequences

- **The page is no longer purely a viewer.** The config file can change while a host is between dispatches, and the next dispatch reads the new value. That is the intended effect, and the same as a hand edit.
- **The token is a bearer secret for one server run.** It lives in a page served only on loopback, and any process that can read that page can use it. That is the same trust as the user's own files.
- **Committed config shows up as a diff.** Where the project commits its configuration, a change made on the board appears in Git like any edit.
- **Tests guard the boundary.** The server tests check every rejection, and that no other route writes anything.

## Alternatives considered

- **Keep the board read-only and document the hand edit.** Rejected: the user asked for the control where the models are shown, and the edit is small, reversible and bounded.
- **A form post without a token.** Rejected: cross-site requests from other pages could change the configuration.
- **Let the board dispatch with a chosen model.** Rejected: that is the dispatcher ADR 0004 rules out.
