<div align="center">

<img src="docs/assets/fenrir-logo.svg" width="96" alt="fenrir logo">

# fenrir

**A lightweight skill that lets your coding agents plan, build and review each other's work.**

[![CI](https://github.com/Olsondy/fenrir/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Olsondy/fenrir/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node.js 22+](https://img.shields.io/badge/node-%3E%3D22-339933.svg)](https://nodejs.org)

English | [简体中文](README.zh-CN.md)

</div>

fenrir is a skill, not another client. You stay in the agent you already use, such as Claude Code, and ask it to run a requirement. It brings in agents from other vendors to plan, build and review, and comes back to you for the decisions.

- **No new app.** No desktop client, hosted service or database. The skill and one small command line tool run on your machine.
- **Your own agents.** fenrir uses the Claude Code, Codex and Antigravity CLIs you are already logged into.
- **Cross-vendor review.** Choose who plans, builds and reviews. No agent approves its own work, and nothing is merged without your agreement.
- **As much process as the change needs.** `lite` is one worker and a short path to the merge; `full` adds independent plans, your sign-off and parallel sub-tickets.
- **Plain files.** Rules are Markdown, configuration is one YAML file, and agents work in Git worktrees.

## How it works

```mermaid
flowchart LR
  R([Requirement]) --> P[Plan] --> B[Build] --> V[Review] --> C[CI] --> M([Merge])
  V -. send back .-> B
  U((You)) -. sign off .-> P
  U -. agree .-> M
```

- **The skill** holds the workflow. Your agent follows it as the **host**: it plans, writes the task cards and checks the results.
- **The `fenrir` CLI** is the skill's required helper. It starts the other agents in the background, tells the host when they finish and records the run. The host calls it for you.

The [skill](skills/fenrir/SKILL.md) says which steps a change needs.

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
fenrir setup    # installs the skill and drafts .fenrir/config.yaml
```

**3. Ask your agent**

For example, in Claude Code:

```text
Use the fenrir skill to add CSV export to the orders page.
```

From here on you talk to your agent. After upgrading fenrir, run `fenrir setup` again.

## Board

To see your runs at a glance, open the local board with `fenrir board`.

![The fenrir board with four example requirements in the Plan, Build, Review and Done columns](docs/assets/board.png)

## Documentation

- [CLI guide](docs/cli.md): commands, configuration, the board, Windows
- [Example configuration](skills/fenrir/fenrir.example.yaml)
- [Workflow rules](skills/fenrir/SKILL.md)
- [Architecture decisions](docs/decisions/)

## Repository layout

```text
skills/fenrir/          The workflow skill: host rules, role packets, templates
cli/                    The CLI the skill uses, and the board (TypeScript)
skills/dev-sop-herdr/   The first version, frozen: ticket workflow in Herdr panes
docs/                   CLI guide, architecture decisions, notes
install.sh              Installs the skills from a clone, for contributors
```

## Contributing

[Issues](https://github.com/Olsondy/fenrir/issues) and pull requests are welcome. Read [AGENTS.md](AGENTS.md) for the project rules, and run the [development checks](docs/cli.md#development-checks) before opening a pull request.

## License

[MIT](LICENSE)
