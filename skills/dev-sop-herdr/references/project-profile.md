# Project profile and fallbacks

Every role resolves a rule in this order and stops at the first hit:

1. **Project rules** — `AGENTS.md` / `CLAUDE.md` and the docs they point to (UI rules, verification matrix, tracker conventions).
2. **Project profile** — `<repo>/.dev-sop/config.yaml` (schema: [config.example.yaml](../config.example.yaml)). A repo that only has the legacy `<repo>/.agents/dev-sop.yaml` uses that file until the host moves it.
3. **Skill defaults** — the "Defaults" sections in `roles/<role>.md`.

When a role uses a default, it says so in its report (`Verification` or `Open questions`) so gaps in the project rules become visible.

## Creating the profile (host, first run in a repo)

If the repo has no profile, the host drafts `.dev-sop/config.yaml` before Phase A and shows it to the user; it is committed only after the user approves. Detect, don't guess:

| Field | How to detect |
| --- | --- |
| `package_manager` | Lockfile: `pnpm-lock.yaml` → pnpm, `yarn.lock` → yarn, `package-lock.json` → npm, `bun.lock*` → bun, `uv.lock`/`poetry.lock` → uv/poetry, `Cargo.lock` → cargo, `go.sum` → go |
| `verification.*` | Existing scripts only: `package.json` scripts, `Makefile`, `justfile`, `pyproject.toml`, CI workflow steps. Never invent a command that does not exist. |
| `verification.related_tests` | Test runner: vitest → `vitest related --run <files>`, jest → `jest --findRelatedTests <files>`, pytest → `pytest <test paths for changed modules>`, go → `go test <changed packages>` |
| `ui.rules` | `DESIGN.md`, `docs/design/**`, `UI_DESIGN.md`, Storybook, tokens file (`globals.css`, `tailwind.config.*`, `theme.*`) |
| `ui.component_library` | Dependencies: shadcn/ui (`components.json`), Radix, MUI, Ant Design, etc. |
| `ui.award_tier` | Leave empty: `scripts/ui-rules-gate.sh` decides. Set `on`/`off` only when the user explicitly wants to override the detection |
| `ui.skills` | Skills installed for the frontend/design agent kinds that match the work (see role defaults); list only installed ones |
| `paths.frontend` / `paths.backend` | Directory layout; used by review to classify a diff |

Missing fields stay empty; the role defaults then apply.
