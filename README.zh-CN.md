<div align="center">

<img src="docs/assets/fenrir-logo.svg" width="96" alt="fenrir logo">

# fenrir

**一个轻量的技能，让你手上的编程 Agent 分工做计划、写代码、互相审查。**

[![CI](https://github.com/Olsondy/fenrir/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Olsondy/fenrir/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node.js 22+](https://img.shields.io/badge/node-%3E%3D22-339933.svg)](https://nodejs.org)

[官网](https://olsondy.github.io/fenrir/?lang=zh)

[English](README.md) | 简体中文

</div>

fenrir 是一个技能，不是又一个客户端。你留在已经在用的 Agent（例如 Claude Code）里，把需求交给它；它会调用其他厂商的 Agent 来做计划、写代码和审查，需要你决定时再回来问你。

- **不用装新应用**：没有桌面客户端、托管服务或数据库，只有技能和一个小巧的命令行工具，都在你的电脑上运行。
- **用你自己的 Agent**：直接使用你已经登录的 Claude Code、Codex 和 Antigravity CLI。
- **跨厂商审查**：谁做计划、谁写代码、谁审查，由你决定。任何 Agent 都不审批自己的产出，没有你的同意也不会合并。
- **权限由你选择**：worker 默认拥有完整权限，无需额外设置；也可以[限制它的权限](docs/cli.md#choose-the-workers-access)，例如用 Codex 的沙箱，保护你的其他文件。
- **流程随改动大小而定**：`lite` 只用一个 worker，流程简短；`full` 增加独立计划、你的确认，以及可并行的子工单。
- **都是普通文件**：规则是 Markdown，配置是一个 YAML 文件，Agent 在 Git worktree 里工作。

## 工作方式

```mermaid
flowchart LR
  R([需求]) --> P[计划] --> B[构建] --> V[审查] --> C[CI] --> M([合并])
  V -. 退回 .-> B
  U((你)) -. 确认 .-> P
  U -. 同意 .-> M
```

- **技能**承载整个流程。你的 Agent 按它担任**主持者（host）**：做计划、写任务卡、检查结果。
- **`fenrir` CLI** 是技能必需的辅助工具：在后台启动其他 Agent，完成时通知主持者，并记录过程。它由主持者替你调用。

## 快速开始

需要 Git、[Node.js](https://nodejs.org) 22+，以及至少一个已登录的 Agent CLI（`claude`、`codex` 或 `agy`）；跨厂商审查需要两个。GitHub 上的项目还需要 [GitHub CLI](https://cli.github.com)。

**让你的 Agent 安装。** 在你的项目里打开 Agent，告诉它：

```text
帮我安装 fenrir：https://github.com/Olsondy/fenrir
```

它会问你由谁写代码、由谁审查，然后配置好项目。

**或者自己安装：**

```bash
npm install -g @olsondy/fenrir
cd /path/to/your/project
fenrir setup    # 安装技能，问你几个问题，然后写入 .fenrir/config.yaml
```

**然后把需求交给你的 Agent。** 例如在 Claude Code 中：

```text
用 fenrir 技能给订单页增加 CSV 导出。
```

之后只需要和你的 Agent 对话。升级时，重新执行安装命令。

### 给 Agent 的安装步骤

如果用户让你安装 fenrir，请完成以下全部步骤。只装 npm 包还不能使用。

1. 运行 `npm install -g @olsondy/fenrir`。
2. 在用户的项目里运行 `fenrir setup`，不加 `--yes`。它会安装技能、列出要问用户的问题，此时还不写配置。如果当前不在 Git 项目里，先问用户要配置哪个项目。
3. 用用户的语言和通俗的说法提出这些问题，不要替用户回答。告诉用户：worker 对其文件和网络有完整权限。
4. 按用户的回答加上对应选项，运行 `fenrir setup --yes`。
5. 运行 `fenrir doctor`。修复每一条 `fail`，或告诉用户需要做什么。
6. 告诉用户配置了什么，以及怎么开始：在新会话里说“用 fenrir 技能……”，加上需求。

## 看板

想一眼看清所有运行的进度，可以用 `fenrir board` 打开本地看板。

![fenrir 看板：四个示例需求分别处于计划、构建、审查和完成列](docs/assets/board.png)

## 命令

你会用到的：

| 命令 | 作用 |
| --- | --- |
| `fenrir setup` | 安装或更新技能，并创建项目配置 |
| `fenrir doctor` | 检查配置、Agent CLI 和登录状态 |
| `fenrir status` | 查看当前运行：Agent、任务、token 用量和结果 |
| `fenrir board` | 打开本地看板；`--out <file>` 存成一个 HTML 文件，`--stop` 关闭看板 |

由技能替你调用的：

| 命令 | 作用 |
| --- | --- |
| `fenrir dispatch` | 在独立的 worktree 里启动或继续一个 Agent |
| `fenrir watch` | 等待 Agent 完成 |
| `fenrir task add`、`set`、`batch` | 记录任务及其状态 |
| `fenrir mark` | 记录当前阶段：计划、确认、构建、审查、CI 或合并 |
| `fenrir ticket create` | 在 GitHub 上创建子工单 |
| `fenrir host start`、`wait`、`answer`、`check`、`resume`、`stop` | 在单独的会话里运行主持者（需要在配置中开启） |

用 `fenrir <command> --help` 查看各命令的选项。

## 使用指南

以下内容为英文。

- [配置一个项目](docs/cli.md#setup)
- [首次使用 Codex worker 前的检查](docs/cli.md#before-the-first-run-with-a-codex-worker)
- [选择谁写代码、谁审查](docs/cli.md#choose-the-agents)
- [选择模型和验证命令](docs/cli.md#configuration)
- [把 worker 的对话和你自己的分开存放](docs/cli.md#an-agents-own-directory)
- [看懂看板](docs/cli.md#board)
- [在 Windows 上使用](docs/cli.md#windows)

## 参与贡献

欢迎提交 [issue](https://github.com/Olsondy/fenrir/issues) 和 pull request。构建和测试方法见[开发文档](docs/development.md)，项目规则见 [AGENTS.md](AGENTS.md)。

```text
skills/fenrir/          技能：流程规则、角色文件、模板
skills/dev-sop-herdr/   已冻结的第一版：在 Herdr 面板中运行的工单流程
cli/                    技能使用的 CLI，以及看板（TypeScript）
site/                   官网，通过 GitHub Pages 发布
docs/                   使用指南、开发文档、架构决策
install.sh              从克隆的仓库安装技能
```

## 许可证

[MIT](LICENSE)
