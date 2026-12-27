# ADR 0007: The board may set a role's model

- Status: accepted; amended by [ADR 0011](0011-account-per-role.md) (the board may also set a role's home), which [ADR 0017](0017-agent-directory-in-the-role.md) takes back
- Date: 2026-12-11; amended 2026-12-24 (reasoning effort and the managed host, [#78](https://github.com/Olsondy/fenrir/issues/78), see [Amendment](#amendment-2026-12-24-effort-and-the-managed-host)); amended 2026-12-26 (six more settings, [#110](https://github.com/Olsondy/fenrir/issues/110), see [Amendment](#amendment-2026-12-26-the-settings-panel))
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

## Amendment 2026-12-24: effort and the managed host

The user also wants to change the reasoning effort, and both settings for the managed host ([ADR 0009](0009-managed-host.md)), while a run is in progress. Where this section differs from the decision above, this section applies.

- **What the board may write.** `model` and `effort` of `roles.<role>` and of `host`, in an existing section. Nothing else: it does not create a `host` section, change a vendor or touch `launch_args`.
- **The routes.** `PATCH /api/config/roles/<role>` and `PATCH /api/config/host` replace the earlier route. One write carries `model`, `effort` or both, because choosing a model can make a separate effort invalid. Every request check stays as it is and applies to both routes.
- **When it takes effect.** A role uses the new values at its next dispatch or resume, the managed host at its next turn. A running step is never touched. The configuration belongs to the project, so a change applies to all its runs.
- **Levels are the vendor's own words.** The board offers a list per vendor; the configuration accepts any word of the same form. fenrir passes the level on and does not check it against the model.
- **An effort is set in one place.**
  - Set in `launch_args`, it is shown and locked. The model and the effort lock independently.
  - Some agy models carry the level in their name. For these the board changes the level by choosing the sibling model, and a separate `effort` is a configuration error.
- **An unknown effort is not shown.** Without a setting in fenrir the vendor's CLI uses its own configuration, which fenrir does not read.
- **Listing models.** The live board runs `agy models` in the background, with a time limit, when a role uses agy. A failure only leaves the list shorter. A static export starts no vendor CLI.

Alternatives considered:

- **One set of levels for all vendors, mapped by fenrir.** Rejected: the log would name a level that the vendor did not run with.
- **A table in fenrir of the levels each model supports.** Rejected: it goes stale with every new model.
- **A confirmation before the managed host's model changes.** Rejected: the change is reversible. The likely extra cost of the next turn, which may have to read the conversation without its cache, is in a tooltip.

## Amendment 2026-12-26: the Settings panel

The user wants to read the whole configuration on the board, and to change the small settings there without knowing the file's schema. Where this section differs from the text above, this section applies.

- **What the board may write in addition.** Six settings, each a bounded number or a switch: `host.max_open`, `host.max_turns`, `sub_tickets.max_parallel`, `sub_tickets.max_count`, `review.max_cycles` and `board.auto_start`. The list is in `cli/src/config/settings.ts`; a further one needs an amendment here.
- **What stays an edit in the file.** Everything else.
  - `launch_args` hold an agent's sandbox and permissions. `agents.<kind>.command` and `verification` are commands that get executed. If the board could write them, a flaw in the page could become command execution on the user's computer.
  - `kind` cannot change alone, because launch arguments differ per vendor.
- **The route.** `PATCH /api/config/settings` takes one or more of the six by name. Every request check above applies to it. The server refuses any other name, and validates the whole file with the new values before the atomic replace.
- **Missing sections.** The board adds a missing `sub_tickets` or `board` section at the end of the file. It does not create `host`: without it the user's conversation is the host.
- **What the live page reads.** It now also carries launch arguments, vendor commands, assignments and optional skills, all read-only. It does not carry `verification`.
- **A static export carries none of this.** The file may be shared, so it holds no more of the configuration than before.

Alternatives considered:

- **A YAML editor in the page.** Rejected: it could write commands and permissions.
- **Hide the read-only settings.** Rejected: the user would still have to open the file to see what an agent is allowed to do.
