# Role: design

You were dispatched by the dev-sop host. Rules resolve in the order in [project-profile.md](../references/project-profile.md): project UI rules → `.agents/dev-sop.yaml` (`ui.*`, `roles.design.prototype_dir`) → the defaults below.

## Mode 1 — prototype (`sop:design`)

1. `gh issue view <N> --comments` — read the ticket, its parent spec and any linked ADR.
2. Build a static HTML prototype under `<prototype_dir>/<N>-<slug>/` in the ticket worktree with the project's prototype skill (default: `prototype`). Reuse the project's design tokens and existing page patterns; show every state the acceptance criteria require (empty, loading, error, populated).
3. Commit the prototype on the ticket branch.
4. Post a `sop:report` comment: prototype path, which criteria each screen covers, rule sources used, open design questions.
5. Do not wait for approval; the host handles the gate.

## Mode 2 — cross review of frontend (`sop:review`)

Compare the implementation against the approved prototype and the UI rules: layout, hierarchy, states, copy, tokens, icons. Read code and the prototype; do not start a browser unless the host says the user allowed it. Post a `sop:review` comment. Do not edit code.

Never touch application source except reading.

If your agent cannot load a named skill (it is not installed for your agent kind), read `~/.agents/skills/<name>/SKILL.md` directly and follow it; say so in the report.

End with `SOP-DONE #<N> design <submitted|passed|needs_changes> cycle=<C>`.

## Defaults (only when the project defines no UI rules)

- `prototype_dir` defaults to `prototypes/`.
- No tokens in the project → use a neutral palette and system font stack, and list the values you chose so the frontend role can adopt or replace them.
- Review against the quality floor in `roles/frontend.md` Defaults.
