<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/fenrir-mark-dark.svg">
    <img src="docs/assets/fenrir-mark.svg" width="72" alt="fenrir">
  </picture>
</p>

# fenrir

让不同厂商的编程 Agent（Claude Code、Codex、Gemini/Antigravity）在同一个项目里分工、互相审查的协作流程：各家做自己擅长的部分，任何 Agent 都不审批自己的产出。

> 状态：早期。不绑定平台的新版（`skills/fenrir` 与 `fenrir` CLI）提供 lite 模式和 `fenrir board`（本地只读看板，展示运行过程和 GitHub 工单），见 [ADR 0004](docs/decisions/0004-lite-and-board-no-full-mode.md)。`skills/dev-sop-herdr` 是已冻结的第一版。

## 目录

```text
skills/dev-sop-herdr/   第一版：固定角色（prd/design/frontend/backend/review），在 Herdr 面板里运行 Agent，以 GitHub Issues 为工单
skills/fenrir/          新版：配合 fenrir CLI 的 lite 模式主控技能和角色文件，见 skills/fenrir/SKILL.md
cli/                   TypeScript CLI（@olsondy/fenrir），启动方式见 docs/cli.md
docs/decisions/         架构决策记录
install.sh              把技能复制到 ~/.agents/skills
```

## 安装

```bash
git clone https://github.com/Olsondy/fenrir.git
cd fenrir
./install.sh        # 已安装的版本与仓库不同时，先列差异再询问是否覆盖
```

技能是复制安装的：在本仓库修改、提交后，重新运行 `./install.sh` 生效。

CLI 启动与配置：[CLI guide](docs/cli.md)。

## 许可证

[MIT](LICENSE)
