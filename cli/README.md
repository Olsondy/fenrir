# fenrir

A lightweight skill that lets your coding agents plan, build and review each other's work. This package has the skill and the command line tool it uses.

fenrir runs on the Claude Code, Codex and Antigravity CLIs you are already logged into. It needs Node.js 22+ and Git.

```bash
npm install -g @olsondy/fenrir
cd /path/to/your/project
fenrir setup    # installs the skill and drafts .fenrir/config.yaml
```

Then ask your agent, for example in Claude Code:

```text
Use the fenrir skill to add CSV export to the orders page.
```

- [Introduction](https://github.com/Olsondy/fenrir#readme) ([简体中文](https://github.com/Olsondy/fenrir/blob/main/README.zh-CN.md))
- [CLI guide](https://github.com/Olsondy/fenrir/blob/main/docs/cli.md)
- [Issues](https://github.com/Olsondy/fenrir/issues)

MIT
