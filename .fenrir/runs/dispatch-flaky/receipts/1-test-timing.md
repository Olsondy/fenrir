## Result

已完成实现，运行验证受阻：

- **met**：新增共享预算 helper；Vitest 全平台统一为 30 s，无平台分支。
- **met**：`waitFor` 12 s < `cli()` 24 s < 测试预算；普通 watch 等待使用 `withinSeconds(...)`。
- **met**：stale recovery 杀进程前等待状态锁释放，原恢复断言保留。
- **met**：清理只在 monitor 存活时等待，最多 6 s，随后强杀存活进程；保留重试删除。
- **met**：三种锁竞争场景改为 watch 返回后释放锁，有兜底计时器；保留后续检查，删除 600 ms 断言。
- **met**：重启 host 测试改为 timeout 15 s、响应断言 < 10 s；同一 session 记录检查两个正 PID。
- **met**：fixture gate 改为 60 s；三个 sibling 文件的子进程 timeout 均派生自 helper。其他断言未弱化。
- **not met**：守卫最终树通过、lint/type-check 通过，原因见下。

## Changes

修改四个指定测试文件、fixture 和 `vitest.config.ts`；新增 `helpers/timing.ts`、`timing.test.ts`。未修改禁改文件或 `helpers/platform.ts`。

## Verification

- `pnpm lint`
- `pnpm type-check`
- `pnpm --dir cli exec vitest run test/dispatch.test.ts test/timing.test.ts`
- `pnpm test`

以上均尝试执行，但 pnpm 启动阶段退出 1：读取用户目录的 `pnpm/config/config.yaml` 遇到 `EPERM`，实际检查未运行。

- `git diff --check`：通过。
- 手动回填 `timeout: 15_000`：静态守卫扫描正确报告 `cli.test.ts:11`；已恢复。Vitest 负向验证未运行。

## Blocked or open

`cli/test/adapters.test.ts:362` 仍有 `timeout: 120_000`，守卫会失败。该文件由 host 管理，未修改；需 host 修正后，在权限允许的环境重跑上述验证。