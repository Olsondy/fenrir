```markdown
## Goal

使 `cli/test/dispatch.test.ts` 在高负载 macOS（load 14–54）、Windows 11 本地全量运行以及 GitHub Actions（`ubuntu-latest`、`windows-latest`）下稳定通过，确保完整 `pnpm test` 仅在 fenrir 实际存在功能回归时失败，且不削弱任何一条测试对 fenrir 行为契约的验证，也不引入新依赖。

## Approach

经源码审查，现有不稳定并非单一的“超时太短”，而是由 **4 类产品代码根因** 与 **4 类测试架构/时序缺陷** 叠加造成，需同步治理：

### 一、产品代码根因（有源码证据）

1. **锁排队（Lock Convoy）阻塞 monitor 握手与 watch（解释 Windows 并发测试偶发失败）**
   - 在 [dispatch.ts](<worktree>/cli/src/commands/dispatch.ts#L184-L268) 中，`withRunLock`（`.fenrir/state.lock`）包裹了 `ensureWorktree`（顺序执行 4 个 `git` 子进程，含 `git worktree add`）和 `excludeRuns`。
   - 释放 `state.lock` 后，`dispatch` 调用 [startWorker](<worktree>/cli/src/commands/dispatch.ts#L108-L157)（硬编码 10 s 超时），而子进程 [worker.ts](<worktree>/cli/src/run/worker.ts#L71-L77) 必须先拿到同一个 `state.lock` 写入 `{ pid, monitor_pid }` 才发送 `{ ready: true }`。
   - 并发执行两个 `dispatch` 时，第二个 `dispatch` 抢到 `state.lock` 执行慢速 `git worktree add`，直接阻塞第一个 `dispatch` 的 `worker` 握手；在 Windows 全量测试多文件并行或高负载下，极易击穿 `startWorker` 10 s、`withRunLock` 10 s 或测试 `cli()` 15 s 超时 `(guess：未实测具体报错栈，可通过在并发测试失败时打印 stderr/超时点确认)`。
   - **治本方案**：将锁按职责分离——`.fenrir/dispatch.lock` 仅用于串行化 `dispatch` 的 worktree/exclude 准备，`.fenrir/state.lock` 仅保护毫秒级的 `run.json` 与 `current-run` 读写（严格偏序 `dispatch.lock -> state.lock`，无死锁可能）；并将无副作用的 `git check-ref-format` 移至锁外。同时在 [store.ts](<worktree>/cli/src/run/store.ts#L48-L69) 中用 `Promise.all` 并行执行 `projectPaths` 的两个独立 `git` 命令。

2. **`worker.ts` 内部并发 `updateAgent` 竞态与锁放大**
   - 在 [worker.ts](<worktree>/cli/src/run/worker.ts#L54-L78) 中，`child.stdout.on("data")` 发现 `session_id` 后立即异步调用 `updateAgent({ session_id })`，与主流程的 `updateAgent({ pid, monitor_pid })` 并发争抢 `state.lock`。
   - 这不仅凭空增加一次锁竞争和 Windows 瞬态重命名重试，还会产生 `session_id` 已落盘而 `pid` / `monitor_pid` 仍为 `null` 的中间状态，导致依赖 `session_id` 就绪的读者看到 `monitor_pid === null`。
   - **治本方案**：在 `startup` 完成前的 `data` 回调仅缓存 `sessionId`，待 `startup` 完成后通过一次 `updateAgent` 合并写入 `{ pid, monitor_pid, ...(sessionId ? { session_id: sessionId } : {}) }`，随后再放行后续 `session_id` 更新沿 `pending` 链串行写入。

3. **`atomicWrite` 在锁内执行多余的 `rm` 系统调用，拉长 `rename` 后未放锁窗口**
   - 在 [store.ts](<worktree>/cli/src/run/store.ts#L103-L114) 中，`rename(temporary, file)` 成功后，`finally` 仍无条件执行 `rm(temporary, { force: true })`，在 `run.json` 已对无锁读者可见后继续占用 `state.lock`。
   - **治本方案**：仅在 `rename` 未成功时清理临时文件。

### 二、测试架构与时序缺陷（有源码证据）

4. **`recovers stale running state` 精确踩中 `rename` 后、`rm(state.lock)` 前的 `SIGKILL` 窗口（解释 Ubuntu CI 退 3 且 `afterEach` 10 s 超时）**
   - 在 [dispatch.test.ts](<worktree>/cli/test/dispatch.test.ts#L658-L666) 中，`waitFor` 不加锁轮询 `readRun`，一旦看到 `session_id` 刚由 `rename` 落盘，下一行立即 `SIGKILL` 杀掉 `agent.monitor_pid`。若 `monitor` 尚未执行完 `withRunLock` 的 `finally { rm(state.lock) }`（尤其是还夹着一次多余的 `rm(temporary)`），`.fenrir/state.lock` 会永久遗留在磁盘上。
   - 随后 `watch --timeout 4` 拿不到锁，4 s 后返回 `3`（timeout）；测试断言 `expect(recovered.code).toBe(2)` 失败，进入 [afterEach](<worktree>/cli/test/dispatch.test.ts#L63-L88)；`afterEach` 看到 `agent.status === "running"`，在 monitor 已死的情况下无条件调用 `waitFor(..., 10_000)` 死等满 10 s，恰好撞上 Linux 的 `hookTimeout: 10_000`！
   - **治本方案**：
     - 在 `SIGKILL` `monitor_pid` 前，执行 `await withRunLock(root, async () => {})` 作为同步屏障，确保 `monitor` 已完成该次状态写入并释放 `state.lock`；
     - 修复 `afterEach`：检查 `monitor_pid` 是否存活，monitor 已死时绝不盲等 10 s；monitor 存活但未在短时间内退出时强杀 `monitor_pid` 与 `agent.pid`，避免孤儿进程阻塞清理或 Windows `rm`。

5. **进程启动放大效应与仅限 Windows 的 5 s Vitest 超时（解释高负载 macOS 随机 1–9 个测试 5 s 超时）**
   - `cli/test/dispatch.test.ts` 共 29 个测试用例：每个 `beforeEach` 顺序跑 5 个 `git` 进程（共 145 个 `git` 进程）；每次 `cli()` 调用都冷启动 `node --import tsx src/cli.ts`，且每次 `dispatch` 又 `fork` 一个 `node --import tsx src/run/worker.ts` + `spawn` 一个 `fake-agent.cjs`（单个用例可达 20–38 个子进程、4–10 次 `tsx` 冷启动）。
   - 而 [vitest.config.ts](<worktree>/cli/vitest.config.ts#L6-L12) 仅对 Windows 放宽超时，macOS/Linux 仍为 5 s / 10 s，在 load 14–54 下必然随机击穿 5 s `(guess：单次 tsx 冷启动在 load 14–54 下耗时 1–2 s，需在高负载 macOS 上实测分阶段耗时验证)`。
   - **治本方案**：
     - 全平台统一放宽 `cli/vitest.config.ts` 的 `testTimeout` 与 `hookTimeout` 至 `30_000`；
     - `beforeAll` 一次性初始化模板 Git 仓库，`beforeEach` 通过 `cp(..., { recursive: true })` 复制，直接省去 145 个 `git` 子进程；
     - 将不测试 CLI 进程边界的调用（前置数据准备、纯逻辑/参数/状态校验分支）改为进程内调用 `dispatch()` / `status()` / `watch()`（仍真实运行 git worktree、detached worker 与 fake-agent），同时保留完整覆盖所有 CLI 边界（exit 0/1/2/3、stdout/stderr 格式、调用方退出后 monitor 存活、重启 host 从 linked worktree watch、跨进程并发 dispatch/watch）的 `cli()` 子进程测试，大幅削减 `node --import tsx` 启动次数。

6. **脆弱的硬编码墙钟预算与 `fake-agent.cjs` 8 秒自毁阈值**
   - [fake-agent.cjs](<worktree>/cli/test/fixtures/fake-agent.cjs#L28) 在 8 s 后自动越过 `--fake-gate` 退出，高负载下会导致带门控的测试（overlap、timeout、watch 等）在写 gate 前提前结束；改为 `60_000` ms。
   - `honors the watch deadline under lock contention`（[dispatch.test.ts](<worktree>/cli/test/dispatch.test.ts#L592-L611)）硬编码 `setTimeout(800)` + `expect(Date.now() - started).toBeLessThan(600)`，一旦 `watch()` 内的 `projectPaths`（2× git）在高负载下耗时超过 600–800 ms 即误报；改为由显式 Promise 信号控制锁释放（配 `4_000` ms 兜底定时器），断言 `watch` 在锁释放前（`released === false`）即按 deadline 返回 `code: 3`，测试在 `watch` 返回后立即放锁，既消除漂移又加速执行。
   - 提高 `watches from a restarted host...`、`recovers stale running state...`、`recovers legacy state...` 的 `--timeout` 参数以及 `cli()` / `waitFor()` 内部超时，使其不会被高负载下的进程启动开销误伤。

## Interfaces

### 1. `cli/src/run/store.ts`（新增导出，保持已有导出完全向后兼容）

- 保留并兼容所有现有导出：`projectPaths`, `currentRun`, `readRun`, `withRunLock`, `writeRun`, `updateAgent`, `atomicWrite`, `RunLockTimeoutError`, `retryTransient`, `validateId`, `runDirectory`, `projectFile`, `git`。
- 新增导出：
  ```ts
  export async function withDispatchLock<T>(
    root: string,
    operation: () => Promise<T>,
    options?: { deadline?: number },
  ): Promise<T>;
  ```
  - 内部与 `withRunLock` 共用私有辅助函数 `withNamedLock(root, lockName, operation, { timeoutMs, deadline })`。
  - `withRunLock` 继续使用 `.fenrir/state.lock` 与默认 `10_000` ms 锁等待上限（行为与 `docs/cli.md` 完全一致）。
  - `withDispatchLock` 使用 `.fenrir/dispatch.lock` 与默认 `30_000` ms 锁等待上限，超时报错包含 `.fenrir/dispatch.lock` 路径与清理指引。

### 2. CLI 参数、配置键与状态 Schema

- 无新增或变更的 CLI flag、`fenrir.yaml` 配置键、`run.json` 字段或退出码语义。
- `.fenrir/` 运行目录下新增临时锁目录 `.fenrir/dispatch.lock`（仅在 `dispatch` 准备 worktree/排重期间短暂存在，位于既有 `.fenrir/` 排除范围内）。

## Changes

### 产品代码

- **[cli/src/run/store.ts](<worktree>/cli/src/run/store.ts)**
  - `projectPaths`：改为使用 `Promise.all` 并行执行 `git rev-parse --git-common-dir` 与 `git worktree list --porcelain -z`，减少每个命令的启动延迟。
  - `atomicWrite`：追踪 `renamed` 标志，仅在未成功 `rename` 时于 `finally` 中清理临时文件，消除锁内多余 `rm` syscall 并缩短 `rename` 到释放锁的窗口。
  - `withRunLock` / 新增 `withDispatchLock`：提取共享锁实现 `withNamedLock`，支持 `.fenrir/state.lock`（默认 10 s）与 `.fenrir/dispatch.lock`（默认 30 s），报错文案清晰指明对应锁路径。

- **[cli/src/commands/dispatch.ts](<worktree>/cli/src/commands/dispatch.ts)**
  - 将 `git check-ref-format --branch` 从 `ensureWorktree` 提前到锁外（与 `validateId` 并列做无副作用前置校验）。
  - 重构 `dispatch` 的加锁结构为 `withDispatchLock` 包裹三步：
    1. 短持 `withRunLock` 读取并校验 `run` / `resume` 条件及跨 run 同 worktree 占用冲突（失败时直接抛错，零副作用）；
    2. 释放 `state.lock` 后（仍持有 `dispatch.lock`），执行 `excludeRuns`、`ensureWorktree` 与创建 `logs`/`messages` 目录；
    3. 短持 `withRunLock` 重新读取最新 `run.json`（避免覆盖步骤 2 期间其他已退出 worker 的更新），复核 `previous` 存在性后写入新 `agent` 记录并更新 `current-run`。
  - 彻底打破慢速 `git worktree add` 对 `state.lock` 的占用，使并发 `worker` 握手与 `watch` 不再被阻塞。

- **[cli/src/run/worker.ts](<worktree>/cli/src/run/worker.ts)**
  - 在 `execute` 中增加 `initialized` 状态标志：在 `await startup` 完成前，`child.stdout.on("data")` 仅记录解析到的 `sessionId` 而不提前触发独立 `updateAgent`。
  - `await startup` 后，一次性调用 `updateAgent(root, run, agent.name, { pid: child.pid ?? null, monitor_pid: process.pid, ...(sessionId ? { session_id: sessionId } : {}) })` 并将结果挂入 `pending` 链头，再置 `initialized = true`；之后若 `data` 事件发现新的 `sessionId`，沿 `pending` 链串行执行 `updateAgent`。
  - 消除 `worker` 内部并发抢锁及 `session_id` 先于 `monitor_pid` 落盘的竞态。

### 测试配置、夹具与测试文件

- **[cli/vitest.config.ts](<worktree>/cli/vitest.config.ts)**
  - 移除仅限 Windows 的条件分支，全平台统一设置 `testTimeout: 30_000`、`hookTimeout: 30_000`，并更新注释说明子进程集成测试在高负载 POSIX 与 Windows 上都需要足够进程调度余量。

- **[cli/test/fixtures/fake-agent.cjs](<worktree>/cli/test/fixtures/fake-agent.cjs)**
  - 第 28 行门控安全兜底超时从 `8000` 提高到 `60_000`（60 s），避免高负载下带 `--fake-gate` 的用例在写 gate 前提前结束。

- **[cli/test/dispatch.test.ts](<worktree>/cli/test/dispatch.test.ts)**
  - **模板仓库复用**：新增 `beforeAll` / `afterAll` 建立并清理模板 Git 仓库（含初始提交、`worker.md`、`task.txt`、`.agents/`、`fake adapter.cjs`）；`beforeEach` 通过 `cp(template, root, { recursive: true })` 复制并调用 `configure()`，省去 145 个 `git` 子进程。
  - **健壮的 `afterEach`**：新增 `processExists(pid)` 检查；终止 `agent.pid` 后仅当 `monitor_pid` 存活时短等待状态落盘（如 3 s），一旦 `monitor_pid` 退出立即跳出等待；若超期仍存活则 `SIGKILL` 清理 `monitor_pid` 与 `agent.pid`，彻底消除 `afterEach` 10 s 假挂起。
  - **同步屏障消除 `recovers stale running state` 锁竞态**：在 `process.kill(agent.monitor_pid, "SIGKILL")` 前执行 `await withRunLock(root, async () => {})`，保证 `monitor` 已完成写入并释放 `state.lock`；将 `watch --timeout` 由 `"4"` 调整为 `"10"`（仍严格证明双进程消失后恢复为 `failed`、写诊断文件、`exit_code: null` 且 CLI 返回 `2`）。
  - **去墙钟竞态的锁竞争测试**：重构 `honors the watch deadline under lock contention`，用可显式触发的 Promise + `4_000` ms 兜底定时器替代 `setTimeout(800)` 和 `Date.now() - started < 600`；断言 `result.code === 3`、`released === false`、`reported_at === null` 以及后续 `watch --timeout 0` 可消费事件（仍严格证明 `watch` 遵守 deadline 而不等待锁释放，且如果回归成阻塞至锁释放/10 s 锁超时，`released` 会变 `true` 或返回 `0` 从而立即捕获）。
  - **合理调整剩余测试内超时**：
    - `cli()` 辅助函数 `timeout` 从 `15_000` 提高到 `25_000`；`waitFor()` 默认 deadline 从 `10_000` 提高到 `20_000`；
    - `watches from a restarted host in a linked worktree...` 中 `watch --timeout` 从 `"5"` 调整为 `"15"`，响应时间断言调整为 `< 10_000`（显著小于 `--timeout 15`，仍证明事件唤醒而非超时返回，且远低于 ADR 0001 的 1 分钟指标），同步更新用例标题以匹配断言；
    - `recovers legacy state with a null pid...` 中 `watch --timeout` 从 `"4"` 调整为 `"10"`（覆盖 1 s legacy grace period + 进程启动余量，仍证明恢复返回 `2`）。
  - **合理分流进程内与子进程调用**：直接导入 `dispatch` / `status` / `watch` 用于测试前置数据准备及纯逻辑/输入变体断言，同时**明确保留**使用 `cli()` 子进程覆盖：
    - `dispatch` 调用方退出后 detached monitor 存活与 `status` / `status --json` CLI 输出；
    - 跨进程并发 `dispatch`（`serializes concurrent dispatches...`）与跨进程并发 `watch`（`claims distinct events across concurrent watchers...`）；
    - 重启独立 host `watch` 从 linked worktree 上报 exit 0 + 单行 JSON；
    - `watch` 失败 agent exit 2、超时 exit 3、stale 恢复 exit 2；
    - `dispatch` / `status` / `watch` 错误输入与损坏状态的 CLI exit 1 代表用例。
  - **新增针对性防回归验证**：在 `dispatch.test.ts` 中新增用例（或在并发测试中增强验证）证明 `dispatch.lock` 在 worktree 准备期间不阻塞对 `state.lock` 的访问（例如验证 `withDispatchLock` 持有期间 `withRunLock` 可立即获取，或验证 `worker` 写入的 `monitor_pid` 与 `session_id` 不会出现 `session_id` 已存在而 `monitor_pid` 为 `null` 的情况）。

### 兄弟位置（Sibling places）

- **[cli/test/cli.test.ts](<worktree>/cli/test/cli.test.ts)**：将第 10 行 `spawnSync` 的 `timeout: 10_000` 提高到 `25_000`，避免高负载下全量 `pnpm test` 转而在该文件偶发超时。
- **[cli/test/doctor.test.ts](<worktree>/cli/test/doctor.test.ts)**：将第 95 行 `execute` 的 `timeout: 15_000` 提高到 `25_000`，与 `vitest.config.ts` 的 30 s 测试预算保持一致。
- **[docs/cli.md](<worktree>/docs/cli.md)**：更新 “Dispatch and status” 章节中关于锁的说明（第 128–133 行），记录 `.fenrir/state.lock`（状态写入，10 s）与 `.fenrir/dispatch.lock`（worktree/exclude 准备，30 s）的职责分工及被强杀后的清理指引，并同步列明 `cli/src/run/store.ts` 导出的 `withDispatchLock`。

## Acceptance criteria

- `pnpm lint`、`pnpm type-check`、`pnpm test`、`pnpm build` 与 `git diff --check` 在仓库根目录全部通过。
- 在高负载 macOS（load 14–54）下连续运行多次（例如 10 次）`pnpm test`，`cli/test/dispatch.test.ts` 与其余测试文件 0 次失败、0 次超时。
- 在 Windows 11 本地连续运行多次（例如 5 次）完整 `pnpm test`，`serializes concurrent dispatches and completions without losing agents` 及全部用例 0 次失败。
- 在 GitHub Actions `ubuntu-latest` 与 `windows-latest` 上连续通过 CI（所有 4 个检查项）。
- 针对 `recovers stale running state when both the fake agent and monitor disappear` 连续单独循环运行（例如 30 次），0 次返回 exit 3 且 0 次触发 `afterEach` 钩子超时。
- 针对 `honors the watch deadline under lock contention` 连续运行全部 3 个场景，在人为延缓或高负载下均稳定返回 `code: 3` 且不泄露锁；当人为破坏 `watch` 的 deadline 检查时，测试仍能可靠失败。
- `cli/src/commands/dispatch.ts` 中 `ensureWorktree` 执行期间不再持有 `.fenrir/state.lock`；新增测试验证持有 `dispatch.lock` 时 `withRunLock` 不被阻塞。
- `cli/src/run/worker.ts` 首次状态写入包含 `pid` 与 `monitor_pid`（若已收到则一并包含 `session_id`），不再出现 `session_id` 已写入而 `monitor_pid` 为 `null` 的竞态。
- `cli/test/dispatch.test.ts` 依然通过真实 CLI 子进程验证了全部退出码（0 / 1 / 2 / 3）、detached 存活、跨工作树重启 watch 与跨进程并发竞争。
- `docs/cli.md` 与代码中的锁文件及导出函数保持一致。
- `package.json` 与 `cli/package.json` 未新增任何依赖。

## Risks and open questions

1. **高负载 macOS 下的实际耗时基线尚未实测 `(guess)`**
   - 因本轮无命令执行权限，未能实测高负载下 `tsx` 冷启动耗时、模板 `cp` 复制耗时以及 `dispatch.test.ts` 改造前后的单用例耗时分布。
   - **如何解决**：实现后在高负载 macOS 上跑 `pnpm --dir cli exec vitest run test/dispatch.test.ts --reporter=verbose`（以及 10 次连续 `pnpm test`），若个别并发/多步骤用例仍接近 30 s，再评估是否在 `cli/vitest.config.ts` 中适度限制 `maxWorkers`（例如按 CPU 核数或上限 2–4）以降低全量测试时的自我进程风暴。

2. **Windows 并发测试偶发失败的精确错误栈尚未复现确认 `(guess)`**
   - 现有证据仅记录该测试在 Windows 全量运行中失败一次、隔离运行 3/3 通过，推测主因是 `state.lock` Lock Convoy 叠加 `startWorker` 10 s / `waitFor` 10 s / `cli()` 15 s 超时，但也可能叠加 Windows 上 `git worktree add` 或 `rm(root)` 的瞬态句柄竞争。
   - **如何解决**：在改造前后于 Windows 11 上连续跑完整 `pnpm test`（建议 10 次）并记录完整 stdout/stderr；若仍出现失败，根据日志确认是否需要为 `excludeRuns` 增加 `retryTransient` 包装（Windows 防病毒软件偶发 `EPERM`/`EBUSY`）。

3. **生产环境中 `monitor` 在持 `state.lock` 时被强杀的自动恢复问题**
   - 本计划通过 `withRunLock` 屏障修复了测试中故意 `SIGKILL` 击中持锁窗口的问题，但未改变 `docs/cli.md` 第 132–133 行定义的“锁持有者被强杀后 10 秒报错并提示人工删锁”契约（也避免破坏测试中通过空目录 `mkdir(state.lock)` 模拟锁竞争的逻辑）。
   - **如何解决**：确认产品侧是否希望保持现有显式人工清理契约；如果未来希望 `state.lock` 支持基于 owner PID 的自动陈旧锁回收，需单独变更 `docs/cli.md` 契约并设计防 PID 复用与原子创建协议。

4. **模板 Git 仓库 `cp` 在 Windows 上的权限与隐藏目录兼容性 `(guess)`**
   - Node 22 的 `fs.promises.cp(..., { recursive: true })` 在复制 `.git` 目录和 `fake adapter.cjs` 时，需确认 Windows 与 POSIX 均保留文件可执行位（或复制后对 `command` 补一次 `chmod(command, 0o755)`）且不复制旧的 `.fenrir` / `.worktree`。
   - **如何解决**：在 `beforeAll` 中确保模板仓库在任何 `dispatch` 之前创建（绝不写入 `.fenrir` 或 `.worktree`），在 `beforeEach` 复制后保持 `chmod`，并在 `ubuntu-latest`、`windows-latest` 与 macOS 上实测验证。

5. **`startWorker` 与 `watch` 的成对 10 s 启动宽限期**
   - `dispatch.ts` 第 126 行（`startWorker` 10 s）与 `watch.ts` 第 86 行（`pid === null` 10 s 宽限期，写明于 `docs/cli.md` 第 188–189 行）是成对契约。本计划先通过消除 Lock Convoy 和合并 `worker.ts` 写入来解决延迟，不修改这对 10 s 契约。
   - **如何解决**：若高负载 macOS 实测仍出现 `Agent monitor did not start within 10 seconds.`（因 `fork` + `tsx` 自身启动耗时超过 10 s），再评估是否仅在测试中通过预构建或同步调整两处超时并更新 `docs/cli.md`。

## Out of scope

- 将 `pnpm test` 改造为依赖 `pnpm build` 产物运行（CI 中 `pnpm test` 先于 `pnpm build`，改变该顺序会影响开发与 CI 流程）。
- 为 `.fenrir/state.lock` 引入基于 PID 文件的自动 stale-lock 抢占协议（会改变 `docs/cli.md` 既有锁契约）。
- 重构 `cli/test/doctor.test.ts` 的内部测试结构（仅同步调整其子进程超时以匹配 `vitest.config.ts`）。
- 修改任何 vendor adapter 协议、live smoke 测试（`FENRIR_LIVE_SMOKE`）或 `skills/` 目录下的技能文档。
```
