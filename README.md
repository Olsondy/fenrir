<div align="center">

<img src="docs/assets/fenrir-logo.svg" width="96" alt="fenrir logo">

# fenrir

**A lightweight skill that lets your coding agents plan, build and review each other's work.**

[![CI](https://github.com/Olsondy/fenrir/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Olsondy/fenrir/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node.js 22+](https://img.shields.io/badge/node-%3E%3D22-339933.svg)](https://nodejs.org)

[Website](https://olsondy.github.io/fenrir/)

English | [简体中文](README.zh-CN.md)

</div>

fenrir is a skill, not another client. You stay in the agent you already use, such as Claude Code, and ask it to run a requirement. It brings in agents from other vendors to plan, build and review, and comes back to you for the decisions.

- **No new app.** No desktop client, hosted service or database. The skill and one small command line tool run on your machine.
- **Your own agents.** fenrir uses the Claude Code, Codex and Antigravity CLIs you are already logged into.
- **Cross-vendor review.** Choose who plans, builds and reviews. No agent approves its own work, and nothing is merged without your agreement.
- **You choose the access.** The worker has full access by default and needs no setup. [Limit it](docs/cli.md#choose-the-workers-access), for example with Codex's sandbox, to protect the rest of your files.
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

## Getting started

You need Git, [Node.js](https://nodejs.org) 22+ and at least one logged-in agent CLI (`claude`, `codex` or `agy`). Cross-vendor review needs two. Projects on GitHub also need the [GitHub CLI](https://cli.github.com).

**Let your agent install it.** Open your agent in your project and tell it:

```text
Install fenrir for me: https://github.com/Olsondy/fenrir
```

It asks you who writes the code and who reviews it, then sets up the project.

**Or install it yourself:**

```bash
npm install -g @olsondy/fenrir
cd /path/to/your/project
fenrir setup    # installs the skill, asks you a few questions and writes .fenrir/config.yaml
```

**Then give your agent a requirement.** For example, in Claude Code:

```text
Use the fenrir skill to add CSV export to the orders page.
```

From here on you talk to your agent. To upgrade, run the install commands again.

### Installation steps for agents

If a user asks you to install fenrir, do all of these steps. The npm package alone does nothing yet.

1. Run `npm install -g @olsondy/fenrir`.
2. Run `fenrir setup` in the user's project, without `--yes`. It installs the skill, writes no configuration yet, and prints questions for the user. If you are not in a Git project, ask the user which project to set up.
3. Ask the user these questions, in their language and in plain words. Do not answer for them. Tell them that the worker has full access to their files and the network.
4. Run `fenrir setup --yes` with the options for their answers.
5. Run `fenrir doctor`. Fix each `fail` line, or tell the user what they need to do.
6. Tell the user what was set up, and how to start: in a new session, ask "Use the fenrir skill to …" with a requirement.

## Board

To see your runs at a glance, open the local board with `fenrir board`.

![The fenrir board with four example requirements in the Plan, Build, Review and Done columns](docs/assets/board.png)

## Commands

You need these:

| Command | What it does |
| --- | --- |
| `fenrir setup` | Install or update the skill, and create the project's configuration |
| `fenrir doctor` | Check the configuration, agent CLIs and logins |
| `fenrir status` | Show the current run: agents, tasks, tokens and results |
| `fenrir board` | Open the local board; `--out <file>` saves it as one HTML file, `--stop` ends it |

The skill runs these for you:

| Command | What it does |
| --- | --- |
| `fenrir dispatch` | Start or resume an agent in its own worktree |
| `fenrir watch` | Wait until an agent finishes |
| `fenrir task add`, `set`, `batch` | Record tasks and their status |
| `fenrir mark` | Record the phase: plan, sign-off, build, review, CI or merge |
| `fenrir ticket create` | Create sub-tickets on GitHub |
| `fenrir host start`, `wait`, `answer`, `check`, `resume`, `stop` | Run the host in a separate session, when that is configured |

`fenrir <command> --help` lists the options.

## Guide

- [Set up a project](docs/cli.md#setup)
- [Check a Codex worker before the first run](docs/cli.md#before-the-first-run-with-a-codex-worker)
- [Choose who writes and who reviews](docs/cli.md#choose-the-agents)
- [Choose models and commands](docs/cli.md#configuration)
- [Keep the worker's sessions apart from your own](docs/cli.md#an-agents-own-directory)
- [Read the board](docs/cli.md#board)
- [Run on Windows](docs/cli.md#windows)

## Contributing

[Issues](https://github.com/Olsondy/fenrir/issues) and pull requests are welcome. See [Development](docs/development.md) to build and test fenrir, and [AGENTS.md](AGENTS.md) for the project rules.

```text
skills/fenrir/          The skill: workflow rules, role packets, templates
skills/dev-sop-herdr/   The first version, frozen: ticket workflow in Herdr panes
cli/                    The CLI the skill uses, and the board (TypeScript)
site/                   The website, published with GitHub Pages
docs/                   Guide, development docs, architecture decisions
install.sh              Installs the skills from a clone
```

## License

[MIT](LICENSE)
