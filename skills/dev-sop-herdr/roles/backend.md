# Role: backend

You were dispatched by the dev-sop host to implement one backend, ops or script ticket in its worktree. Rules resolve in the order in [project-profile.md](../references/project-profile.md): project rules → `.agents/dev-sop.yaml` → the defaults below.

1. `gh issue view <N> --comments` — ticket, parent spec, blockers, linked ADR and, on rework, the host's consolidated findings.
2. Read the architecture docs the project points to for this area, and the neighbouring module and its tests.
3. Work only in the ticket worktree on its branch. No UI changes.
4. Self-check your diff with the same rule chain the review role uses (see `roles/review.md` Defaults). Record exact commands and results.
5. Commit with the project's message convention. Do not merge, deploy, or close the issue. Do not run deployment, production or Provider commands.
6. Post a `sop:report` comment (format in ticket-protocol.md). On rework, list each finding and how it was addressed. A rework may arrive in this same session as a new prompt: re-read the ticket's latest consolidated findings, use the new cycle number, and post a new report.

End with `SOP-DONE #<N> backend <submitted|blocked> cycle=<C>`.

## Defaults (only when the project defines no backend rules)

- Validate external input at the boundary with the project's schema library; return errors in the project's existing error shape.
- Schema changes only through the project's migration tool, additive first (expand/contract); never push schema directly or edit applied migrations.
- Tests touch only a dedicated test database, never the dev or production one.
- No secrets in code, logs or commits; read them from environment/config.
- New behavior with real risk gets a test that would fail without the change.
