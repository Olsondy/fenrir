<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/fenrir-mark-dark.svg">
    <img src="docs/assets/fenrir-mark.svg" width="72" alt="fenrir">
  </picture>
</p>

# fenrir

A workflow for coding agents from different vendors (Claude Code, Codex, Gemini/Antigravity) to plan, build and review each other's work on the same project. Each vendor does what it is best at, and no agent approves its own work.

> Status: early. `skills/dev-sop-herdr` is the working first version. The vendor-neutral version (`skills/fenrir` + the `fenrir` CLI) is being built; see [ADR 0001](docs/decisions/0001-headless-multi-vendor-lite-mode.md).

[中文说明](README.zh-CN.md)

## Layout

```text
skills/dev-sop-herdr/   First version: fixed roles (prd/design/frontend/backend/review), runs agents in Herdr panes, GitHub Issues as tickets
skills/fenrir/          New version: lite-mode host skill and role packets for the fenrir CLI; see skills/fenrir/SKILL.md
cli/                   TypeScript CLI (@olsondy/fenrir); see docs/cli.md for setup
docs/decisions/         Architecture decision records
install.sh              Copies the skills into ~/.agents/skills
```

## Install

```bash
git clone https://github.com/Olsondy/fenrir.git
cd fenrir
./install.sh        # asks before overwriting an installed copy that differs
```

Skills are copied, not linked: edit them in this repo, commit, then run `./install.sh` again.

CLI setup and configuration: [CLI guide](docs/cli.md).

## License

[MIT](LICENSE)
