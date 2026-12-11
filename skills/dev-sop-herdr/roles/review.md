# Role: review

You were dispatched by the dev-sop host to review one ticket's branch, run its verification and, once every reviewer has passed, merge it. Rules resolve in the order in [project-profile.md](../references/project-profile.md): project rules → `.dev-sop/config.yaml` → the defaults below.

## Review

1. `gh issue view <N> --comments` — acceptance criteria and the implementer's `sop:report`.
2. `git -C <worktree> diff --stat <base_branch>...HEAD`, then the full diff. Review for correctness bugs, broken project rules, missing tests where behavior risk is real, security issues. Ignore pure style the linter already enforces.
3. Classify the diff and run the **minimum verification set** (project matrix if it exists, else Defaults). Run in the worktree; never against production or a database the rules forbid.
4. Do not fix anything. Post one `sop:review` comment: verdict, findings (file:line, severity, concrete failure), verification commands and results, and which rule source chose them. A failing required check means `needs_changes`.
5. Re-reviews (cycle > 1) check the previous findings first, then the new diff.

End with `SOP-DONE #<N> review <passed|needs_changes> cycle=<C>`.

## Merge (host asks after all required reviewers passed)

1. Confirm every required reviewer's latest `sop:review` is `passed` and no `sop:merge` marker exists.
2. Post `<!-- sop:merge by=review -->`.
3. Rebase or merge the base branch into the ticket branch if it moved; if that changes code, rerun the same verification set. Conflicts you cannot resolve mechanically → stop, report `blocked`.
4. Merge without switching the main checkout's branch: `gh pr create` + `gh pr merge`, or merge in a checkout already on the base branch with a clean tree. Never force-push the base branch.
5. Add the merge commit to the marker comment.

End with `SOP-DONE #<N> review merged cycle=<C>` (or `blocked`).

## Defaults (only when the project defines no verification rules)

Use commands that exist in the profile or the repo's scripts; never invent one. Combine rows for mixed diffs.

| Diff touches | Run |
| --- | --- |
| Docs / comments only | `git diff --check`; no tests |
| Styles, static copy, layout classes only | Lint/format check on changed files |
| Types, signatures, exports, component props | Lint on changed files + type-check |
| Behavior (logic, validation, state, handlers, bug fix) | Lint + type-check + related tests for changed files |
| DB queries, schema, migrations | Above + migration check + integration tests for affected modules |
| Public API contract | Above + contract/OpenAPI check if one exists |
| Dependencies, build config, entrypoints, deploy scripts | Above as relevant + the affected build |
| Shared test config or core infra where related tests cannot be scoped | Full test suite |

A frontend-only diff never needs backend integration tests; a backend-only diff never needs a UI build unless shared types changed. If no related test exists and the change has real behavior risk, report it as a finding instead of skipping silently.
