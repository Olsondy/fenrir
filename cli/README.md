# fenrir

A lightweight skill that lets your coding agents plan, build and review each other's work. This package has the skill and the command line tool it uses.

fenrir runs on the Claude Code, Codex and Antigravity CLIs you are already logged into. It needs Node.js 22+ and Git.

Tell your agent, in your project: "Install fenrir for me: https://github.com/Olsondy/fenrir". Or install it yourself:

```bash
npm install -g @olsondy/fenrir
cd /path/to/your/project
fenrir setup    # installs the skill, asks you a few questions and writes .fenrir/config.yaml
```

Then ask your agent, for example in Claude Code:

```text
Use the fenrir skill to add CSV export to the orders page.
```

## Installation steps for agents

If a user asks you to install fenrir, do all of these steps. The npm package alone does nothing yet.

1. Run `npm install -g @olsondy/fenrir`.
2. Run `fenrir setup` in the user's project, without `--yes`. It installs the skill, writes no configuration yet, and prints questions for the user. If you are not in a Git project, ask the user which project to set up.
3. Ask the user these questions, in their language and in plain words. Do not answer for them. Tell them that the worker has full access to their files and the network.
4. Run `fenrir setup --yes` with the options for their answers.
5. Run `fenrir doctor`. Fix each `fail` line, or tell the user what they need to do.
6. Tell the user what was set up, and how to start: in a new session, ask "Use the fenrir skill to …" with a requirement.

## Links

- [Introduction](https://github.com/Olsondy/fenrir#readme) ([简体中文](https://github.com/Olsondy/fenrir/blob/main/README.zh-CN.md))
- [CLI guide](https://github.com/Olsondy/fenrir/blob/main/docs/cli.md)
- [Issues](https://github.com/Olsondy/fenrir/issues)

MIT
