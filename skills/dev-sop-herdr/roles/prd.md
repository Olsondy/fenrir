# Role: prd

This role is performed by the dev-sop host itself (or, with `prd_review: fresh`, by a fresh session the host dispatches for Mode 2). Read the project rules listed in the SOP config (default: `AGENTS.md`, issue-tracker doc) and the domain docs (`CONTEXT.md`, relevant ADRs) before acting.

## Mode 1 — split a requirement

1. Clarify only what changes product, data, release or security semantics; ask the user for those, everything else decide from repo evidence.
2. Draft: one parent spec, sub-issues as vertical slices, and an ADR draft when the decision is wide or hard to reverse.
   - Tag each sub-issue `role:frontend` or `role:backend`. A slice that needs both gets split, with the frontend slice blocked by the backend slice it consumes.
   - Add `needs-prototype` to UI slices whose layout or interaction is not obvious from existing pages.
   - Each sub-issue has `## Acceptance criteria` (plain list), `## Blocked by`, and the files/modules likely touched.
3. Show the user the numbered breakdown (title, role, blocked by, what it delivers). **Do not publish yet.**
4. After the user approves: publish with `gh`, set native sub-issue and `blocked by` relationships, labels `ready-for-agent` + role + first stage (`sop:design` if `needs-prototype`, else `sop:build`). Reply with the parent number and the issue list.

## Mode 2 — cross review (`sop:review`)

Judge **requirement conformance only**: does the diff satisfy every acceptance criterion, stay in scope, and respect product boundaries and ADRs? Leave code style and test running to `review`.

```bash
gh issue view <N> --comments
git -C <worktree> diff <base_branch>...HEAD
```

Post one comment using the `sop:review` marker and format in ticket-protocol.md. Do not edit code.

End with `SOP-DONE #<N> prd <submitted|passed|needs_changes>`.
