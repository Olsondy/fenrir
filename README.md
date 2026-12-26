<div align="center">

<img src="docs/assets/fenrir-logo.svg" width="96" alt="fenrir logo">

# fenrir

**Coding agents from different vendors plan, build and review each other's work.**

[![CI](https://github.com/Olsondy/fenrir/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Olsondy/fenrir/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node.js 22+](https://img.shields.io/badge/node-%3E%3D22-339933.svg)](https://nodejs.org)

English | [简体中文](README.zh-CN.md)

</div>

fenrir runs a requirement from the plan to the merge with the agent CLIs you already use: Claude Code, Codex and Antigravity. You choose which vendor plans, builds and reviews. No agent approves its own work, and nothing is merged without your agreement.

![The fenrir board with four example requirements in the Plan, Build, Review and Done columns](docs/assets/board.png)

## Features

- **A vendor per role.** Set the CLI, model, reasoning effort and account of each role.
- **Two levels.** `lite` uses one worker and a short process; `full` adds independent plans, your sign-off and parallel sub-tickets.
- **Isolated work.** Agents run headless in Git worktrees; your main checkout stays on its branch.
- **A local board.** `fenrir board` shows runs, agents, messages and GitHub issues, and what is waiting for you.
- **Explicit permissions.** Launch arguments are written out in your configuration; fenrir adds no flag that bypasses an agent's sandbox.

## How it works

```mermaid
flowchart LR
  R([Requirement]) --> P[Plan] --> B[Build] --> V[Review] --> C[CI] --> M([Merge])
  V -. send back .-> B
  U((You)) -. sign off .-> P
  U -. agree .-> M
```

The **host**, an agent session, plans, writes the task cards and checks the results. The `fenrir` CLI starts the other agents and records what they do. Which steps a run needs depends on its level and the change; the [skill](skills/fenrir/SKILL.md) has the rules.

## Getting started

You need Git, [Node.js](https://nodejs.org) 22+, [pnpm](https://pnpm.io) 10 and at least one logged-in agent CLI (`claude`, `codex` or `agy`). Cross-vendor review needs two. Projects on GitHub also need the [GitHub CLI](https://cli.github.com).

**1. Install fenrir**

```bash
git clone https://github.com/Olsondy/fenrir.git
cd fenrir
pnpm install --frozen-lockfile && pnpm build
npm install -g ./cli
```

**2. Set up your project**

```bash
cd /path/to/your/project
fenrir setup     # installs the skills and drafts .fenrir/config.yaml
fenrir doctor    # checks the configuration, agent CLIs and logins
```

**3. Start a run**

Ask your agent in that project, for example in Claude Code:

```text
Use the fenrir skill to add CSV export to the orders page.
```

Follow it with `fenrir board`. After upgrading fenrir, run `fenrir setup` again.

## Documentation

- [CLI guide](docs/cli.md): commands, configuration, the board, Windows
- [Example configuration](skills/fenrir/fenrir.example.yaml)
- [Workflow rules](skills/fenrir/SKILL.md)
- [Architecture decisions](docs/decisions/)

## Repository layout

```text
cli/                    The fenrir CLI and board (TypeScript)
skills/fenrir/          The workflow skill: host rules, role packets, templates
skills/dev-sop-herdr/   The first version, frozen: ticket workflow in Herdr panes
docs/                   CLI guide, architecture decisions, notes
install.sh              Installs the skills from a clone, for contributors
```

## Contributing

[Issues](https://github.com/Olsondy/fenrir/issues) and pull requests are welcome. Read [AGENTS.md](AGENTS.md) for the project rules, and run the [development checks](docs/cli.md#development-checks) before opening a pull request.

## License

[MIT](LICENSE)
