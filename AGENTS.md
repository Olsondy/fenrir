# fenrir — agent instructions

fenrir is an open-source workflow for multi-vendor coding agents. It ships skills and the `fenrir` CLI. Before changing the workflow, read [ADR 0001](docs/decisions/0001-headless-multi-vendor-lite-mode.md), [ADR 0004](docs/decisions/0004-lite-and-board-no-full-mode.md) (scope: one workflow and the board, no ticket workflow), [ADR 0012](docs/decisions/0012-lite-and-full.md) (the levels `lite` and `full`) and [ADR 0014](docs/decisions/0014-sub-tickets.md) (one worker per ticket, sub-tickets).

## Layout and ownership

- `skills/dev-sop-herdr/` — first version, **frozen**. Only bug fixes that its users hit; no new features. Installed as `dev-sop`.
- `skills/fenrir/` — new version skill (host + role packets).
- `cli/` — the `fenrir` CLI (TypeScript, Node 22).
- `site/` — the website: static files without a build step ([how to change it](docs/development.md#website)).
- `docs/decisions/` — ADRs, numbered `NNNN-kebab-title.md`. Decisions that are expensive to reverse get an ADR.
- `install.sh` — copies skills into `~/.agents/skills`; `fenrir setup` does the same from the CLI. Every new skill directory must be registered in `install.sh`'s `SKILLS` list and in `SKILL_ENTRIES` (`cli/src/skills/paths.ts`); a test keeps the two equal.

## Rules

- This repo is the source of truth for the skills. Never edit an installed copy under `~/.agents/skills`; edit here, commit, run `./install.sh` or `fenrir setup`.
- Skill and role files state rules only (do / don't). Incident history, dates and reasons go in `docs/notes/` or the ADR, not in role packets.
- Core flows must not depend on third-party skills. Optional skills are declared in config, checked by `fenrir doctor`, and fall back to built-in instructions.
- Nothing in this repo may name a private project, person, path or credential. Examples use fictitious projects.
- Launch args are always explicit in user config. `fenrir setup` drafts the Codex worker without a sandbox ([ADR 0016](docs/decisions/0016-codex-worker-full-access.md)); no other default bypasses an agent's permissions.
- Branches: `feat/`, `fix/`, `docs/`, `chore/`; worktrees under `.worktree/<branch>`. Never switch the main checkout's branch.
- Commit messages, issues, PRs and code comments in English. No AI attribution trailers in commits or PRs.
- README stays an introduction (what, layout, install). Feature docs go elsewhere and README links to them.

## Verification

Run from the repository root with Node 22+ and pnpm 10.18.0.
Run only affected tests locally, and run the full suite in CI.

- Worktree setup: `pnpm install --frozen-lockfile`.
- Lint: `pnpm lint`.
- Type-check (source and tests): `pnpm type-check`.
- Tests: `pnpm test`; it fails after 12 minutes and names the test files still open (`TEST_RUN_LIMIT_MS` changes the limit). Scoped tests: `pnpm --dir cli exec vitest run <test files>` (paths relative to `cli/`). Waits in tests derive from `cli/test/helpers/timing.ts`; `cli/test/timing.test.ts` rejects literal timeouts.
- Build: `pnpm build`.
- Whitespace: `git diff --check`.

CI runs install, lint, type-check, tests and build on Node 22, on Ubuntu and Windows, for every PR and push to main. The tests are split over several machines per system with `--shard`. Paths and process launches must work on both: compare paths with `cli/src/run/paths.ts`, spawn agent CLIs through `cli/src/run/command.ts`.
For skill/doc changes, check links and `git diff --check`; run `bash -n` and `shellcheck` (if installed) on changed shell scripts.
