<div align="center">

<img src="docs/assets/fenrir-logo.svg" width="96" alt="fenrir logo">

# fenrir

**让不同厂商的编程 Agent 一起做计划、写代码、互相审查。**

[![CI](https://github.com/Olsondy/fenrir/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Olsondy/fenrir/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node.js 22+](https://img.shields.io/badge/node-%3E%3D22-339933.svg)](https://nodejs.org)

[English](README.md) | 简体中文

</div>

fenrir 用你已有的 Agent CLI（Claude Code、Codex、Antigravity）把一个需求从计划做到合并。由哪家做计划、写代码、做审查，都由你决定。任何 Agent 都不审批自己的产出，没有你的同意也不会合并。

![fenrir 看板：四个示例需求分别处于计划、构建、审查和完成列](docs/assets/board.png)

## 特性

- **按角色选厂商**：每个角色可以单独设置 CLI、模型、推理强度和账号。
- **两种级别**：`lite` 只用一个 worker，流程简短；`full` 增加独立计划、你的确认，以及可并行的子工单。
- **隔离执行**：Agent 在 Git worktree 里以无界面方式运行，主检出目录的分支不会被切换。
- **本地看板**：`fenrir board` 展示运行过程、Agent、消息和 GitHub issue，以及哪些事在等你处理。
- **权限明确**：启动参数都写在你的配置里，fenrir 不会添加绕过 Agent 沙箱的参数。

## 工作方式

```mermaid
flowchart LR
  R([需求]) --> P[计划] --> B[构建] --> V[审查] --> C[CI] --> M([合并])
  V -. 退回 .-> B
  U((你)) -. 确认 .-> P
  U -. 同意 .-> M
```

**主持者（host）** 是一个 Agent 会话，负责做计划、写任务卡和检查结果；`fenrir` CLI 负责启动其他 Agent 并记录过程。一次运行需要哪些步骤，取决于级别和改动内容，规则见[技能文件](skills/fenrir/SKILL.md)。

## 快速开始

需要 Git、[Node.js](https://nodejs.org) 22+、[pnpm](https://pnpm.io) 10，以及至少一个已登录的 Agent CLI（`claude`、`codex` 或 `agy`）；跨厂商审查需要两个。GitHub 上的项目还需要 [GitHub CLI](https://cli.github.com)。

**1. 安装 fenrir**

```bash
git clone https://github.com/Olsondy/fenrir.git
cd fenrir
pnpm install --frozen-lockfile && pnpm build
npm install -g ./cli
```

**2. 配置你的项目**

```bash
cd /path/to/your/project
fenrir setup     # 安装技能，并起草 .fenrir/config.yaml
fenrir doctor    # 检查配置、Agent CLI 和登录状态
```

**3. 开始一次运行**

在该项目里直接告诉你的 Agent，例如在 Claude Code 中：

```text
用 fenrir 技能给订单页增加 CSV 导出。
```

用 `fenrir board` 查看进度。升级 fenrir 后，重新运行一次 `fenrir setup`。

## 文档

以下文档为英文。

- [CLI 指南](docs/cli.md)：命令、配置、看板、Windows
- [配置示例](skills/fenrir/fenrir.example.yaml)
- [流程规则](skills/fenrir/SKILL.md)
- [架构决策](docs/decisions/)

## 目录结构

```text
cli/                    fenrir CLI 与看板（TypeScript）
skills/fenrir/          流程技能：主持规则、角色文件、模板
skills/dev-sop-herdr/   已冻结的第一版：在 Herdr 面板中运行的工单流程
docs/                   CLI 指南、架构决策、笔记
install.sh              从克隆的仓库安装技能，供贡献者使用
```

## 参与贡献

欢迎提交 [issue](https://github.com/Olsondy/fenrir/issues) 和 pull request。项目规则见 [AGENTS.md](AGENTS.md)；提交 pull request 前请先运行[开发检查](docs/cli.md#development-checks)。

## 许可证

[MIT](LICENSE)
