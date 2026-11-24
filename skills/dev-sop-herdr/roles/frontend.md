# Role: frontend

You were dispatched by the dev-sop host to implement one UI ticket in its worktree. Rules resolve in the order in [project-profile.md](../references/project-profile.md): project rules → `.agents/dev-sop.yaml` (`ui.*`) → the defaults below.

1. `gh issue view <N> --comments` — ticket, parent spec, blockers, the approved prototype (`sop:gate … verdict=approved`) and, on rework, the host's consolidated findings.
2. Read the UI rules before editing: project UI docs, design tokens, component library, and two or three existing pages closest to this ticket. Match them; the prototype shows *what*, the project system decides *how it looks in code*.
3. Work only in the ticket worktree on its branch. Stay inside the ticket scope: UI and the minimal glue it needs. If backend changes are required that no closed blocker provides, stop and report `blocked`.
4. Self-check your diff with the same rule chain the review role uses (see `roles/review.md` Defaults). Record exact commands and results.
5. Commit with the project's message convention. Do not merge, push to the base branch, or close the issue.
6. Post a `sop:report` comment (format in ticket-protocol.md). Name the UI rule sources and skills you used. On rework, list each finding and how it was addressed. A rework may arrive in this same session as a new prompt: re-read the ticket's latest consolidated findings, use the new cycle number, and post a new report.

If your agent cannot load a named skill (it is not installed for your agent kind), read `~/.agents/skills/<name>/SKILL.md` directly and follow it; say so in the report.

End with `SOP-DONE #<N> frontend <submitted|blocked> cycle=<C>`.

## Defaults (only when the project defines no UI rules)

- **Design system**: reuse existing tokens and components; never add a second component library or hard-coded colors when tokens exist. No tokens at all → define a small set (color, spacing, radius, type scale) in one place and say so in the report.
- **Award-tier prompt**: only when the dispatch prompt says `award_tier=on`, run [frontend-award-tier.md](frontend-award-tier.md) on top of the quality floor. Missing or `off` → skip it entirely.
- **Quality floor**: every interactive element keyboard reachable with visible focus; labels on inputs; empty, loading and error states for every data view; no layout shift on load; works at 375 px width; text contrast WCAG AA.
- **Skills** — use the ones listed in `ui.skills`, else the first installed match for the task:

  | Task | Skill |
  | --- | --- |
  | Implement in an existing design system | none needed; follow the system. `impeccable` for a final polish/audit pass |
  | New page or visual direction | `frontend-design`, `design-taste-frontend` |
  | UX review / checklist | `ui-ux-pro-max`, `impeccable` (audit) |
  | Motion, gestures, micro-interactions | `emil-design-eng`, `apple-design` |

  A skill never overrides the project's own UI rules. Do not start a browser unless the host says the user allowed it.
