<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/fenrir-mark-dark.svg">
    <img src="docs/assets/fenrir-mark.svg" width="72" alt="fenrir">
  </picture>
</p>

# fenrir

A workflow for coding agents from different vendors (Claude Code, Codex, Gemini/Antigravity) to plan, build and review each other's work on the same project. Each vendor does what it is best at, and no agent approves its own work.

> Status: early. The vendor-neutral version (`skills/fenrir` + the `fenrir` CLI) runs lite mode and `fenrir board`, a local read-only view of runs and GitHub tickets; see [ADR 0004](docs/decisions/0004-lite-and-board-no-full-mode.md). `skills/dev-sop-herdr` is the frozen first version.

[中文说明](README.zh-CN.md)

## Layout

```text
skills/dev-sop-herdr/   First version: fixed roles (prd/design/frontend/backend/review), runs agents in Herdr panes, GitHub Issues as tickets
skills/fenrir/          New version: lite-mode host skill and role packets for the fenrir CLI; see skills/fenrir/SKILL.md
cli/                   TypeScript CLI (@olsondy/fenrir); see docs/cli.md for setup
docs/decisions/         Architecture decision records
install.sh              Copies the skills into ~/.agents/skills (for contributors; `fenrir setup` does the same)
```

## Install

```bash
git clone https://github.com/Olsondy/fenrir.git
cd fenrir
pnpm install --frozen-lockfile && pnpm build
npm install -g ./cli    # puts `fenrir` on PATH
fenrir setup            # installs the skills and links them for Claude Code
```

Run `fenrir setup` again inside a project to create or migrate its configuration (`.fenrir/config.yaml`), and after upgrading fenrir. Contributors editing the skills can also use `./install.sh`.

Setup, configuration and commands: [CLI guide](docs/cli.md).

## License

[MIT](LICENSE)
