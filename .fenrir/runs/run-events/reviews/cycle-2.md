VERDICT: needs_changes
## Findings
- `cli/src/run/worker.ts:165-172` — high — 正常完成路径（以及 `185-190` 行的 `.catch()` 失败路径）在 `events.exited(...)` 和 `await drain(task, events)` **之前**就调用了 `await updateAgent(...)` 更新 `run.json` 的终态。当 `fenrir watch` 并发轮询运行（标准用法：`dispatch` 后立即 `watch`）时，`updateAgent` 释放 `state.lock` 后、`drain` 将剩余 `agent.activity` 和 `agent.exited` 刷新到 `events.jsonl` 之前，[watch.ts](<repo>/.worktree/feat/run-events/cli/src/commands/watch.ts#L132-L144) 会立即观察到 `status !== "running" && reported_at === null` 并向 `events.jsonl` 写入 `agent.reported` 然后返回，导致两个直接故障：
  1. `events.jsonl` 中 `agent.reported` 排在 `agent.exited`（甚至末尾未排空的 `agent.activity`）之前，违反验收标准 1 的生命周期顺序；
  2. `watch` 提前返回后，若 host 立即执行 `fenrir task set <task> done`（或 `rework`/`failed`/`dropped`）写入 `task.status`，随后 monitor 的 `drain` 才落盘迟到的 `agent.exited`，[tasks.ts](<repo>/.worktree/feat/run-events/cli/src/events/tasks.ts#L1448-L1460) 的 `reduceTasks()` 按序重放时会把已确认的任务状态回退覆盖为 `checking`，并阻断依赖它的 `--after` 任务转为 `ready`。
  此外，[dispatch.test.ts](<repo>/.worktree/feat/run-events/cli/test/dispatch.test.ts#L260-L271) 的 `completed()` 仅等待 `run.json` 离开 `running`，紧接着读取 `events.jsonl` 或 `agent.log`（第 `715-719` 行检查 `drain()` 写入的失败提示）在高负载下同样与未完成的 `drain()` 存在竞态。应在这两条路径中先执行 `events.exited(...)` 与 `await drain(task, events)`（并在 `drain()` 中吞掉 `appendFile(task.agent.log, ...)` 的罕见异常以免阻塞状态提交），再调用 `updateAgent(...)` 发布终态；同时补充并发 `watch` 下的顺序测试。
- `cli/src/commands/dispatch.ts:307-335` — low — 写入 `agent.dispatched`（第 `308` 行）与 `startWorker(task)`（第 `318` 行）共用同一个 `try/catch`，当 `appendEvent(..., "agent.dispatched")` 本身失败时，`startWorker` 从未运行且日志中并无 `agent.dispatched`，但 `catch` 块仍会调用 [dispatch.ts](<repo>/.worktree/feat/run-events/cli/src/commands/dispatch.ts#L162-L182) 的 `recordFailedStart`：若写入故障是瞬时的，会在 `events.jsonl` 中写出一条缺少前置 `agent.dispatched` 的孤儿 `agent.exited`；若日志持续不可写（如目录冲突或权限错误），会再次失败并把原本的 `agent.dispatched` 写入错误包装为令人误解的 `AggregateError`（`the event log could not record the failed start`）。应仅在 `agent.dispatched` 写入成功后再在 `catch` 中调用 `recordFailedStart`。

## Previous findings
1. `cli/src/commands/dispatch.ts:234-235` (high, 仅有 host 记录的 run 导致其他 run 的 dispatch 崩溃) — **fixed**。[store.ts](<repo>/.worktree/feat/run-events/cli/src/run/store.ts#L221-L229) 新增 `readRunOrEmpty`，[dispatch.ts](<repo>/.worktree/feat/run-events/cli/src/commands/dispatch.ts#L213) 与第 `254` 行均改用它，并在 [dispatch.test.ts](<repo>/.worktree/feat/run-events/cli/test/dispatch.test.ts#L578-L588) 增加了回归测试。
2. `cli/src/run/worker.ts:166-192` (high, 启动写状态期间到达 session id 导致 `agent.session` 乱序且重复) — **fixed**。[attempt.ts](<repo>/.worktree/feat/run-events/cli/src/events/attempt.ts#L10-L93) 的 `attemptRecorder` 状态机保证单个 attempt 严格按 `started -> 最多一次 session -> activity -> 恰好一次 exited` 写入，[attempt.test.ts](<repo>/.worktree/feat/run-events/cli/test/attempt.test.ts) 与 `expectLifecycle` 覆盖了各调用顺序。
3. `cli/src/commands/dispatch.ts:299-315` (high, spawn 失败记录 `agent.started(pid: null)` 及重复 `agent.exited`) — **fixed**。[worker.ts](<repo>/.worktree/feat/run-events/cli/src/run/worker.ts#L149-L153) 在 `spawnError` 时不再写 `agent.started`，[dispatch.ts](<repo>/.worktree/feat/run-events/cli/src/commands/dispatch.ts#L162-L182) 的 `recordFailedStart` 先检查 `events.jsonl` 避免重复写 `agent.exited`，缺失二进制测试已断言仅记录 `["agent.dispatched", "agent.exited"]`。
4. `cli/test/dispatch.test.ts` (medium, 缺少事件日志写失败容错测试) — **fixed**。[dispatch.test.ts](<repo>/.worktree/feat/run-events/cli/test/dispatch.test.ts#L590-L614) 新增测试在运行中途将 `events.jsonl` 替换为目录，验证 agent 成功、`agent.log` 记录失败提示且 `watch` 正常返回并在 stderr 输出 warning。
5. `cli/src/commands/task.ts:51-58` (low, `--ref .` 写入空字符串 `""`) — **fixed**。[task.ts](<repo>/.worktree/feat/run-events/cli/src/commands/task.ts#L51-L57) 改为严格检查 `isInside(root, file)`，并在 [events.test.ts](<repo>/.worktree/feat/run-events/cli/test/events.test.ts#L361-L365) 增加 `--ref .` 拒绝用例。
6. `cli/src/adapters/codex.ts:125-140` (low, Codex `file_change` 失败被硬编码为 `completed`) — **fixed**。[codex.ts](<repo>/.worktree/feat/run-events/cli/src/adapters/codex.ts#L139) 改为复用上方计算的 `state`，并在 [adapters.test.ts](<repo>/.worktree/feat/run-events/cli/test/adapters.test.ts#L436-L456) 增加回归测试。
7. `docs/cli.md:271-272` (low, 文档称 `mark` 在状态锁下校验) — **fixed**。[cli.md](<repo>/.worktree/feat/run-events/docs/cli.md#L271-L273) 已收窄为 `task add` 和 `task set` 在锁下校验、`mark` 仅追加。

## Verification
not run: headless mode denies commands.

对 host 提供的验证结果复核：
- `pnpm lint`、`pnpm type-check`、`pnpm build`、`git diff --check`、218 个单测（含 20 进程并发写测试与 cycle 1 全部回归测试）及三家真实 CLI 的 `FENRIR_LIVE_SMOKE=1` 均通过，覆盖充分；
- 测试缺口：[dispatch.test.ts](<repo>/.worktree/feat/run-events/cli/test/dispatch.test.ts#L451-L461) 中先等待 `completed()` 完成后再顺序调用 `watch`，未覆盖 `dispatch` 后立即并发启动 `watch` 等待完成的真实主路径，因此未能暴露上述 [worker.ts](<repo>/.worktree/feat/run-events/cli/src/run/worker.ts#L165-L172) 中 `updateAgent` 早于 `events.exited`/`drain` 的竞态问题。

---

## Disposition (host)

Reviewer: agy 1.5.23, fresh session. All seven cycle 1 findings confirmed fixed. Both new findings verified against the code and fixed in `f3820f6`.

| # | Finding | Disposition |
| --- | --- | --- |
| 1 | high: run.json publishes the end before `agent.exited` is written; a concurrent watch logs `agent.reported` first, and a late exit can reset a task the host already decided | fixed: monitor and failed dispatch write the exit events before the final state write; the reducer moves a task to `checking` only while it is `running`; tests: late exit after `done`, watch running during the agent |
| 2 | low: failed `agent.dispatched` write leads to an orphan `agent.exited` or a misleading combined error | fixed: the failed-start exit is written only after a recorded dispatch; test with an unwritable log |

`review.max_cycles` is 2, so no third cycle ran automatically; the fixes are verified by the host only. Verification: `pnpm lint`, `pnpm type-check`, `pnpm build`, `git diff --check` pass; `pnpm test` 10 files, 221 passed, 6 skipped.
