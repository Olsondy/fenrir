## Goal

交付 ADR 0002 的第 1 项产物，为后续 `fenrir board` 提供完整、实时、结构化的运行期数据层：

1. 为每个 run 建立只追加的本地事件日志 `.fenrir/runs/<id>/events.jsonl`，记录 CLI 生命周期、Agent 实时活动与 Host 任务/阶段状态，且永不被 Git 追踪。
2. 新增 `fenrir task add`、`fenrir task set`、`fenrir mark` 子命令，并为 `fenrir dispatch` 增加 `--task <id>` 关联选项。
3. 为 Claude、Codex、agy 三个适配器实现 `parseActivity(line)`（仅输出动作与消息，过滤 reasoning/thinking 文本），并将 agy 适配器从 `--output-format json` 切换到 `--output-format stream-json`（先实机录制脱敏 fixtures 与 live smoke 验证，再更新测试版本范围）。
4. 更新 `skills/fenrir/SKILL.md` 与文档，规范 host 在 lite 流程各阶段记录任务与阶段的方式，同时保持现有 `run.json`、`status`、`watch` 与无 `events.jsonl` 的旧 run 完全兼容。

## Approach

### 1. 事件日志与并发写入
- 新增 [events.ts](<repo>/.worktree/feat/run-events/cli/src/run/events.ts) 统一管理事件 schema（基于现有 `zod` 依赖，不引入新运行时依赖）、只追加写入、读取与任务状态投影。
- **独立的 per-run 事件锁**：为了满足多个 detached monitor 与 host CLI 并发追加，且不与 [store.ts](<repo>/.worktree/feat/run-events/cli/src/run/store.ts) 的全局 `.fenrir/state.lock` 争抢（避免阻塞 `watch --timeout 0` 或受 issue #17 中 `dispatch` 持锁跨 `git worktree add` 影响），从 `withRunLock` 抽离通用目录锁机制，事件写入使用 `.fenrir/runs/<id>/events.lock`，锁内仅执行一次带 `retryTransient` 包装的 `appendFile`（处理 Windows 的 `EPERM`/`EACCES`/`EBUSY` 瞬时冲突），毫秒级释放。
- **Monitor 内部串行队列与行缓冲**：[worker.ts](<repo>/.worktree/feat/run-events/cli/src/run/worker.ts) 维护 stdout 行缓冲（按 `\r?\n` 切分，保留未换行残片到下个 chunk 或进程关闭时冲刷），将每条完整行交给 `adapter.parseActivity(line)`，通过进程内串行 Promise 队列按到达顺序追加 `agent.activity`，并在退出前冲刷完毕再写 `agent.exited`。单条活动写入异常不杀死正在运行的 agent（记录到 agent log），生命周期写入失败则按既有错误处理。
- **永不追踪 `events.jsonl` 且不破坏现有契约**：
  - [dispatch.test.ts](<repo>/.worktree/feat/run-events/cli/test/dispatch.test.ts#L358-L375) 与 [docs/cli.md](<repo>/.worktree/feat/run-events/docs/cli.md#L135-L139) 明确规定 `runs.track: true` 不得修改 `.git/info/exclude`。
  - 因此 `appendEvent` 在首次创建 `events.jsonl` 时，同时确保 `.fenrir/runs/<id>/.gitignore` 包含 `events.jsonl\n`（仅忽略本目录事件日志，不影响 `run.json` 等文件被 `git ls-files` 发现，且即便 `cp -R` 到 worktree 也会继续生效），同时在仓库根 [.gitignore](<repo>/.worktree/feat/run-events/.gitignore) 加入 `.fenrir/runs/*/events.jsonl`，并在 [skills/fenrir/SKILL.md](<repo>/.worktree/feat/run-events/skills/fenrir/SKILL.md) §6 明确禁止复制或提交 `events.jsonl`。

### 2. 任务与阶段命令（零配置依赖、允许早于首次 dispatch）
- `fenrir task` 与 `fenrir mark` 与 `status`/`watch` 一样不加载 `.agents/fenrir.yaml`，只需 `projectPaths(cwd)` 定位主检出目录。
- Host 会在第一次 `dispatch` 之前调用 `fenrir mark --run <id> plan` 和 `fenrir task add --run <id> ...`，因此两者不要求 `run.json` 先存在：显式提供 `--run <id>` 时直接创建 `.fenrir/runs/<id>/` 并追加 `events.jsonl`；未提供 `--run` 时回退到 `.fenrir/current-run`（若不存在则报错退出 1）。
- 在 `events.lock` 内做读-检-写校验：拒绝重复 task id、自依赖、依赖不存在的 task、对未注册 task 执行 `task set` 或 `dispatch --task`（防拼写错误产生孤儿事件）。
- `run.json` 中 `AgentRecord` 新增可选字段 `attempt?: number` 与 `task?: string`，不传 `--task` 时省略 `task` 字段；`watch` 的 stdout JSON 保持现有 9 个字段完全不变（符合 [dispatch.test.ts](<repo>/.worktree/feat/run-events/cli/test/dispatch.test.ts#L507-L517) 的精确断言）。

### 3. 三适配器 `parseActivity(line)` 与 agy `stream-json` 迁移
- `parseActivity(line: string): AdapterActivity[]` 返回数组而非单对象，因为单条 JSONL 行可能包含多个动作块（如 Claude 一条 `assistant` 消息内同时包含文本与多个 `tool_use` 块）；无法识别的行、空行、截断行与 reasoning/thinking 内容一律返回 `[]`。
- 严格遵循“不显示 reasoning 文本”的决议：显式跳过 Claude 的 `thinking`/`redacted_thinking` 块、Codex 的 `reasoning` item `(guess)` 以及 agy 的同类推理事件 `(guess)`。
- **Codex 无状态去重**：在 `item.started` 发出长耗时动作（`command_execution` → `command`，`mcp_tool_call` → `tool` `(guess)`）以实现实时可见；在 `item.completed` 发出完成后才有完整内容的条目（`file_change` → `file_change`，`agent_message` → `message` `(guess)`），避免同一动作重复刷屏。
- **先录制再编码（agy 及三家活动流）**：
  1. Host 在本机先用已安装的 `agy 1.5.23`、`codex 0.173.0`、`claude 2.1.327` 执行最小化真实探测，录制 `--output-format stream-json` / `--json` 在普通对话、工具/命令调用、resume、失败与空回复/被拒工具场景下的原始 stdout/stderr。
  2. 脱敏（统一替换为假 UUID `00000000-0000-4000-8000-000000000004`，去除本机路径和私有元数据）并写入 `cli/test/fixtures/adapters/`，更新 [README.md](<repo>/.worktree/feat/run-events/cli/test/fixtures/adapters/README.md)。
  3. 依据真实录制更新 [agy.ts](<repo>/.worktree/feat/run-events/cli/src/adapters/agy.ts) 的 `buildCommand`/`buildResume`/`parseSessionId`/`parseResult`/`parseActivity`，以及 [claude.ts](<repo>/.worktree/feat/run-events/cli/src/adapters/claude.ts) 和 [codex.ts](<repo>/.worktree/feat/run-events/cli/src/adapters/codex.ts) 的 `parseActivity`。
  4. 同步更新 [fake-agent.cjs](<repo>/.worktree/feat/run-events/cli/test/fixtures/fake-agent.cjs) 的 `agy` 输出与活动模拟选项。
  5. 运行 `FENRIR_LIVE_SMOKE=1 pnpm --dir cli exec vitest run test/adapters.test.ts` 验证通过后，再更新 `testedVersionRange` 及依赖该范围的 [doctor.test.ts](<repo>/.worktree/feat/run-events/cli/test/doctor.test.ts) 与 [fake-doctor.cjs](<repo>/.worktree/feat/run-events/cli/test/fixtures/fake-doctor.cjs)。

### 4. 工作拆分（Worker 固定接口任务卡 vs Host 交互/协调部分）
- **Host 负责（需实机探针、外网认证、接口拍板与文档/技能编排）**：
  1. 本机采集 agy `stream-json`、codex、claude 真实活动流样本并脱敏提交为 fixtures；确认 `AdapterActivity`、`events.jsonl` 与 CLI 标志的最终定稿。
  2. 更新 [skills/fenrir/SKILL.md](<repo>/.worktree/feat/run-events/skills/fenrir/SKILL.md)、[docs/cli.md](<repo>/.worktree/feat/run-events/docs/cli.md)、[.gitignore](<repo>/.worktree/feat/run-events/.gitignore)，以及扩展 [skills.test.ts](<repo>/.worktree/feat/run-events/cli/test/skills.test.ts)（支持两级子命令如 `task add` / `task set` 校验）。
  3. 运行 `FENRIR_LIVE_SMOKE=1` 实机验证，更新 `testedVersionRange`、[fake-doctor.cjs](<repo>/.worktree/feat/run-events/cli/test/fixtures/fake-doctor.cjs)、[doctor.test.ts](<repo>/.worktree/feat/run-events/cli/test/doctor.test.ts)，并执行全量验证与提交。
- **可交给 Worker 的固定接口任务卡（在 Host 提交脱敏 fixtures 并锁定接口后顺序派发）**：
  - **任务卡 1（三适配器 `parseActivity` 与 agy `stream-json` 实现）**：固定修改 `cli/src/adapters/*`、`cli/test/adapters.test.ts`、`cli/test/fixtures/fake-agent.cjs`，完全离线可测。
  - **任务卡 2（事件日志模块、`task`/`mark` 命令与 `dispatch`/`worker`/`watch` 接入）**：固定修改 `cli/src/run/events.ts`、`cli/src/run/store.ts`、`cli/src/run/worker.ts`、`cli/src/commands/{task,mark,dispatch,watch}.ts`、`cli/src/cli.ts` 及 `cli/test/{events,cli,dispatch}.test.ts`，完全离线可测。

## Interfaces

### 1. 适配器接口（[cli/src/adapters/types.ts](<repo>/.worktree/feat/run-events/cli/src/adapters/types.ts) & [cli/src/adapters/index.ts](<repo>/.worktree/feat/run-events/cli/src/adapters/index.ts)）

```ts
export type ActivityKind = "command" | "file_change" | "tool" | "message";

export interface AdapterActivity {
  kind: ActivityKind;
  /** Single-line, non-empty human-readable summary (bounded length, e.g. <= 240 chars). */
  summary: string;
  /** Optional bounded extra context (e.g. <= 2048 chars); omitted when empty. */
  detail?: string;
}

export interface Adapter {
  // ...existing members unchanged...
  /** Parse one completed stdout line into normalized activity events; ignores unrecognized and reasoning lines. */
  parseActivity(line: string): AdapterActivity[];
}
```
- `@olsondy/fenrir/adapters`（[cli/src/adapters/index.ts](<repo>/.worktree/feat/run-events/cli/src/adapters/index.ts)）新增导出 `ActivityKind`、`AdapterActivity`。

### 2. 事件日志数据模型（新建 `cli/src/run/events.ts`）

```ts
export const taskStatusSchema = z.enum([
  "planned",
  "ready",
  "running",
  "checking",
  "rework",
  "waiting-user",
  "done",
  "failed",
  "dropped",
]);
export type TaskStatus = z.infer<typeof taskStatusSchema>;

export const workflowPhaseSchema = z.enum([
  "plan",
  "signoff",
  "build",
  "review",
  "ci",
  "merge",
]);
export type WorkflowPhase = z.infer<typeof workflowPhaseSchema>;

export const activityKindSchema = z.enum([
  "command",
  "file_change",
  "tool",
  "message",
]);
```

每行 `events.jsonl` 均包含信封 `{ at: ISO-8601, run: string, source: "cli" | "agent" | "host", type: ... }`：

| `source` | `type` | 载荷字段（注意 `exactOptionalPropertyTypes: true`，无值时省略可选键） |
| --- | --- | --- |
| `cli` | `agent.dispatched` | `agent`, `attempt`, `role`, `kind`, `branch`, `worktree`, `log`, `final_message_file`, `resumed`, `session_id` (`string \| null`), `task?` |
| `cli` | `agent.started` | `agent`, `attempt`, `pid` (`number \| null`), `monitor_pid`, `task?` |
| `cli` | `agent.session` | `agent`, `attempt`, `session_id`, `task?` |
| `cli` | `agent.exited` | `agent`, `attempt`, `status` (`"succeeded" \| "failed"`), `exit_code` (`number \| null`), `final_message_file`, `session_id` (`string \| null`), `recovered?`, `task?` |
| `cli` | `agent.reported` | `agent`, `attempt`, `status` (`"succeeded" \| "failed"`), `exit_code` (`number \| null`), `task?` |
| `agent` | `agent.activity` | `agent`, `attempt`, `kind` (`ActivityKind`), `summary`, `detail?`, `task?` |
| `host` | `task.added` | `task`, `title`, `owner`, `after` (`string[]`) |
| `host` | `task.updated` | `task`, `status` (`TaskStatus`), `note?`, `ref?` |
| `host` | `phase.marked` | `phase` (`WorkflowPhase`), `note?` |

核心导出函数：
- `eventsFile(root: string, runId: string): string`
- `withEventsLock<T>(root: string, runId: string, operation: () => Promise<T>, options?: { deadline?: number }): Promise<T>`
- `appendEvent(root: string, runId: string, event: RunEvent): Promise<void>`（自动确保目录与局部 `.gitignore` 存在，在 `withEventsLock` 内追加）
- `appendEventLocked(root: string, runId: string, event: RunEvent): Promise<void>`（供已在 `withEventsLock` 内的读-检-写操作调用）
- `readEvents(root: string, runId: string): Promise<RunEvent[]>`（文件不存在返回 `[]`）
- `projectTasks(events: readonly RunEvent[]): Map<string, ProjectedTask>`（推导任务当前状态、依赖就绪状态及关联 `attempts`，满足：agent 成功退出移至 `checking` 而非 `done`；`task.updated` 显式推进到 `done`/`rework`/`waiting-user` 等；当某任务变为 `done` 后，依赖它的 `planned` 任务自动满足就绪条件转为 `ready`）

### 3. `run.json` 与 `WorkerTask` 兼容扩展
- [cli/src/run/store.ts](<repo>/.worktree/feat/run-events/cli/src/run/store.ts) 的 `agentSchema` 增加可选字段：
  - `attempt: z.number().int().positive().optional()`
  - `task: z.string().optional()`
  - `validateId(id: string, label = "run or agent"): string`（默认文案保持 `"Invalid run or agent id ..."`，兼容既有测试断言）
- [cli/src/run/worker.ts](<repo>/.worktree/feat/run-events/cli/src/run/worker.ts) 的 `WorkerTask` 保持 `agent: AgentRecord`（自动携带 `attempt` 与 `task`）。

### 4. CLI 命令与参数（[cli/src/cli.ts](<repo>/.worktree/feat/run-events/cli/src/cli.ts)）

- `fenrir dispatch ... [--task <id>]`
  - 新增可选标志 `--task <id>`；未传时行为与之前完全一致；`--resume` 默认继承原 agent 的 `task`，若显式传入不同的 `--task` 则报退出码 1。
- `fenrir task add <task> --title <text> --owner <who> [--run <id>] [--after <task>...]`
  - `<task>` 使用 `validateId(id, "task")`；`--after <id>` 采用 Commander 可重复选项（如 `--after t1 --after t2`，避免 variadic 选项在位置参数前吞掉 `<task>`，同时若单个值含逗号可明确规定仅接受单个 id 或拆分——建议统一用可重复选项并在 `--help` 注明）。
  - 校验 `<task>` 未重复、不能依赖自身、`--after` 目标已存在。
- `fenrir task set <task> <status> [--run <id>] [--note <text>] [--ref <path>]`
  - 校验 `<task>` 已注册、`<status>` 属于 9 种合法状态之一、`--ref` 若提供则非空且不越界到仓库外（转换为项目相对正斜杠路径，避免写入本机绝对路径）。
- `fenrir mark <phase> [--run <id>] [--note <text>]`
  - 校验 `<phase>` 属于 `plan | signoff | build | review | ci | merge`。
- 退出码：上述新命令成功返回 `0` 并打印单行确认，参数或状态校验失败向 stderr 输出可执行修复提示并返回 `1`。
- 配置键：`.agents/fenrir.yaml` Schema（[cli/src/config/schema.ts](<repo>/.worktree/feat/run-events/cli/src/config/schema.ts)）**无变更**。

## Changes

### 运行状态与事件核心
- **新建 `cli/src/run/events.ts`**：实现事件与任务/阶段 Zod schema、per-run `events.lock`、带 `retryTransient` 的只追加写入、局部 `.gitignore` 写入、`readEvents` 与 `projectTasks`。
- **[cli/src/run/store.ts](<repo>/.worktree/feat/run-events/cli/src/run/store.ts)**：
  - 抽出通用目录锁辅助函数（如 `withLock(lockPath, operation, options)`）供 `withRunLock` 和 `withEventsLock` 复用，避免重复实现 Windows/POSIX 锁轮询与超时逻辑。
  - `agentSchema` 增加可选字段 `attempt`、`task`；`validateId` 增加可选 `label` 参数且保留默认错误信息。
- **[cli/src/run/worker.ts](<repo>/.worktree/feat/run-events/cli/src/run/worker.ts)**：
  - 增加 `stdoutBuffer` 逐行解析逻辑，调用 `adapter.parseActivity(line)` 并经串行队列写入 `agent.activity` 事件；进程关闭后冲刷剩余残片。
  - 在 `startup` 持久化后写 `agent.started`（及首次发现的 `agent.session`），运行中首次发现 `session_id` 时写 `agent.session`，退出更新 `run.json` 后写 `agent.exited`（用布尔守卫确保正常路径与异常兜底只写一次 `agent.exited`）。

### CLI 命令与入口
- **新建 `cli/src/commands/task.ts`**：实现 `taskAdd(options, cwd?)` 与 `taskSet(options, cwd?)`（在 `withEventsLock` 内校验存在性/重复性/依赖有效性并追加 `task.added`/`task.updated`）。
- **新建 `cli/src/commands/mark.ts`**：实现 `mark(options, cwd?)`（校验 phase 并追加 `phase.marked`）。
- **[cli/src/commands/dispatch.ts](<repo>/.worktree/feat/run-events/cli/src/commands/dispatch.ts)**：
  - `DispatchOptions` 增加 `task?: string`；校验 `--task` 格式与已注册性、处理 `--resume` 继承与冲突检查。
  - 为 `AgentRecord` 计算递增 `attempt`（兼容无 `attempt` 的旧记录，视为从 1 递增到 2）并写入可选 `task`。
  - `writeRun` 成功后写入 `agent.dispatched`；若 `startWorker` 失败更新 `status: "failed"` 后补写 `agent.exited`。
- **[cli/src/commands/watch.ts](<repo>/.worktree/feat/run-events/cli/src/commands/watch.ts)**：
  - Stale recovery 分支写 `agent.exited`（带 `recovered: true`）。
  - 记录 `reported_at` 后写 `agent.reported`，stdout JSON 载荷保持原 9 字段不变。
- **[cli/src/cli.ts](<repo>/.worktree/feat/run-events/cli/src/cli.ts)**：
  - `dispatch` 注册 `--task <id>`。
  - 注册 `task` 命令组（子命令 `add`、`set`）与 `mark` 命令。

### 适配器与 Fixtures
- **[cli/src/adapters/types.ts](<repo>/.worktree/feat/run-events/cli/src/adapters/types.ts)** & **[cli/src/adapters/index.ts](<repo>/.worktree/feat/run-events/cli/src/adapters/index.ts)**：新增并导出 `ActivityKind`、`AdapterActivity`、`Adapter.parseActivity`。
- **[cli/src/adapters/shared.ts](<repo>/.worktree/feat/run-events/cli/src/adapters/shared.ts)**：新增单行解析辅助 `parseJsonLine(line)` 与单行/详情截断辅助 `summarizeLine(text, max)`、`truncateDetail(text, max)`，避免三个适配器重复编写文本清洗逻辑。
- **[cli/src/adapters/claude.ts](<repo>/.worktree/feat/run-events/cli/src/adapters/claude.ts)**：实现 `parseActivity(line)`（解析 `assistant` 消息的 `content` 数组：`Bash` → `command`，编辑/写入类工具 → `file_change`，其他 `tool_use` → `tool`，非空 `text` → `message`；显式忽略 `thinking`/`redacted_thinking`/`system`/`user`/`result` `(guess)`）。
- **[cli/src/adapters/codex.ts](<repo>/.worktree/feat/run-events/cli/src/adapters/codex.ts)**：实现 `parseActivity(line)`（`item.started` 处理 `command_execution`/`mcp_tool_call`；`item.completed` 处理 `file_change`/`agent_message`；显式忽略 `reasoning` 与生命周期控制行 `(guess)`）。
- **[cli/src/adapters/agy.ts](<repo>/.worktree/feat/run-events/cli/src/adapters/agy.ts)**：
  - 将 `--output-format` 从 `"json"` 切换为 `"stream-json"`。
  - 依据实机录制格式更新 `parseSessionId`、`parseResult`（含空回复与 `denied_actions` 处理）并实现 `parseActivity(line)`（过滤 reasoning/thinking）。
  - 在 `FENRIR_LIVE_SMOKE=1` 通过后更新 `testedVersionRange`。
- **`cli/test/fixtures/adapters/`**：
  - 录制并脱敏更新 `agy-success.txt`、`agy-failure.txt` 为 `stream-json` 格式，新增三家的活动流录制文件（如 `claude-activity.txt`、`codex-activity.txt`、`agy-activity.txt`），同步更新 [cli/test/fixtures/adapters/README.md](<repo>/.worktree/feat/run-events/cli/test/fixtures/adapters/README.md)。

### Sibling places（测试、配置与文档）
- **[cli/test/fixtures/fake-agent.cjs](<repo>/.worktree/feat/run-events/cli/test/fixtures/fake-agent.cjs)**：同步更新 `agy` 输出为 `stream-json` 行格式，新增 `--fake-activity` 开关以在集成测试中输出各类活动行（含 reasoning 行以验证过滤）。
- **[cli/test/adapters.test.ts](<repo>/.worktree/feat/run-events/cli/test/adapters.test.ts)**：
  - 更新 `agy` 命令契约测试（`stream-json`）、`emptyTurns.agy` 与截断尾行测试（移除 `if (kind !== "agy")` 豁免）、替换原 pretty-printed JSON 测试。
  - 新增三适配器 `parseActivity` 单元测试（覆盖 `command`/`file_change`/`tool`/`message`、reasoning 过滤、未识别行与损坏 JSON、Claude 单行多块）。
  - 扩展 `live adapter smoke` 检查项：验证流式输出中 `parseActivity` 可解析出至少一条有效活动且不报错。
- **新建 `cli/test/events.test.ts`**：测试事件读写、任务投影状态机（`planned`→`ready` 自动解阻、agent 成功→`checking`、失败→`failed`、`task.updated` 推进到 `done`/`rework`/`waiting-user`）、并发多进程追加无行交错/丢事件、`task add`/`task set`/`mark` 校验与错误退出码、无 `events.jsonl` 的旧 run 兼容性。所有等待均从 [cli/test/helpers/timing.ts](<repo>/.worktree/feat/run-events/cli/test/helpers/timing.ts) 派生。
- **[cli/test/dispatch.test.ts](<repo>/.worktree/feat/run-events/cli/test/dispatch.test.ts)**：
  - 增加 `dispatch --task`、resume 继承/冲突校验、全生命周期事件序列（`dispatched` → `started` → `session` → `activity` → `exited` → `reported`）、stale recovery 补写 `agent.exited`、以及 `runs.track: true` 下 `events.jsonl` 不被 `git ls-files --others --exclude-standard` 列出的断言（同时保留原 `info/exclude` 不变测试）。
- **[cli/test/cli.test.ts](<repo>/.worktree/feat/run-events/cli/test/cli.test.ts)**：将 `task`、`mark` 加入 `--help` 断言列表，并补充 `task`/`mark` 参数错误返回退出码 1 的用例。
- **[cli/test/skills.test.ts](<repo>/.worktree/feat/run-events/cli/test/skills.test.ts)**：扩展命令与标志提取逻辑以支持两级子命令（`fenrir task add`、`fenrir task set`、`fenrir mark`），并调整单次 `helpFlags` 超时预算（如 `within(0.1)` 或批量执行）确保所有 help 检查在 `testTimeoutMs` 内稳定通过。
- **[cli/test/doctor.test.ts](<repo>/.worktree/feat/run-events/cli/test/doctor.test.ts)** & **[cli/test/fixtures/fake-doctor.cjs](<repo>/.worktree/feat/run-events/cli/test/fixtures/fake-doctor.cjs)**：当 agy（以及视 live smoke 情况而定的 codex/claude）更新 `testedVersionRange` 后，同步更新默认模拟版本与精确 pin 断言。
- **[skills/fenrir/SKILL.md](<repo>/.worktree/feat/run-events/skills/fenrir/SKILL.md)**：仅陈述规则（do/don't，不写事故历史），在 §2–§7 加入何时调用 `fenrir mark`（`plan`/`signoff`/`build`/`review`/`ci`/`merge`）、`fenrir task add`、`fenrir task set`（含 `waiting-user`、`checking`→`done`/`rework`）、`fenrir dispatch --task`，并在 §6 写明 `runs.track: true` 时不复制/提交 `events.jsonl`。
- **[docs/cli.md](<repo>/.worktree/feat/run-events/docs/cli.md)**：更新顶段命令列表，新增 `Events, tasks and phases` 小节，更新 `Agent adapters` 中 `parseActivity` 说明与 agy 表格。
- **[.gitignore](<repo>/.worktree/feat/run-events/.gitignore)**：追加 `.fenrir/runs/*/events.jsonl`。

## Acceptance criteria

- 执行 `fenrir task add --run <id> <task> --title "..." --owner host [--after ...]`、`fenrir task set --run <id> <task> <status> [--note "..."] [--ref "..."]`、`fenrir mark --run <id> <phase> [--note "..."]` 会向 `.fenrir/runs/<id>/events.jsonl` 追加合法 JSONL 事件（包含 `at`, `run`, `source`, `type`），可在首次 `dispatch` 前运行，非法状态/阶段/重复 id/不存在依赖/未注册任务均返回退出码 1。
- `fenrir dispatch --task <id>` 将该次尝试与任务关联并在 `events.jsonl` 中记录 `agent.dispatched`、`agent.started`、`agent.session`、`agent.activity`、`agent.exited`；`--resume` 默认沿用原任务且递增 `attempt`，传入冲突 `--task` 返回退出码 1；`fenrir watch` 记录 `agent.reported`（并在 stale recovery 时补写 `agent.exited`）。
- 多个 detached monitor 与 host CLI 并发向同一 run 追加事件时，无 JSONL 行截断、交错或丢失，且不阻塞 `watch --timeout 0` 的锁判定。
- 三个适配器均实现 `parseActivity(line)`，能从脱敏录制 fixtures 中提取 `command`、`file_change`、`tool`、`message` 活动，显式忽略 reasoning/thinking 与未识别行；`agy` 使用 `--output-format stream-json`，能在流式输出中尽早提取 session id 并正确处理成功、失败、空回复与 `denied_actions`，且 `FENRIR_LIVE_SMOKE=1` 下 agy（及三家）实机验证通过后才更新 `testedVersionRange`。
- `projectTasks(events)` 正确计算任务状态：agent 成功退出仅将任务置于 `checking`，经 `fenrir task set ... done` 后才为 `done`，并自动解除下游依赖任务的 `planned` 状态进入 `ready`。
- 现有 `run.json`（无 `attempt`/`task` 字段）、无 `events.jsonl` 的旧 run、`status` 文本/JSON 输出、`watch` 的 9 字段 JSON 输出及 `runs.track: true` 不修改 `.git/info/exclude` 均保持完全兼容。
- `events.jsonl` 在 `runs.track: false` 与 `runs.track: true` 两种模式下均不会被 Git 追踪（`git ls-files --others --exclude-standard` 不包含 `events.jsonl`）。
- `skills/fenrir/SKILL.md` 包含记录任务、阶段与 `dispatch --task` 的纯规则指令，且扩展后的 `cli/test/skills.test.ts` 验证通过（含 `task add`、`task set`、`mark` 的全部标志）。
- 根目录全量校验在 Ubuntu 与 Windows 均通过：`pnpm lint`、`pnpm type-check`、`pnpm test`（含 `timing.test.ts` 守卫）、`pnpm build`、`git diff --check`。

## Risks and open questions

- **agy `stream-json` 确切行格式未知 `(guess)`**：目前仅确认 `agy --help` 列出该参数，未录制真实输出（包括 conversation id 字段名、工具/命令/文件事件类型、thinking 字段名、终端结果与 `denied_actions` 格式）。**解决方式**：在编码适配器之前，先由 host 实机录制一次 agy 1.5.23 的多种场景输出并脱敏入库。
- **Codex 0.173.0 与 Claude 2.1.327 活动事件完整字段 `(guess)`**：现有 `cli/test/fixtures/adapters/` 仅包含极简一轮问答，缺少工具调用、命令执行、文件修改与 thinking/reasoning 块。**解决方式**：host 同步采集或从已有本地日志（如 `dispatch-flaky` 的 codex worker 日志）脱敏提取完整活动 fixtures 后再锁定映射细节。
- **`fenrir task add` / `mark` 在首次 `dispatch` 前是否初始化 `run.json` 与 `current-run`**：方案推荐仅写 `events.jsonl`（保持 `run.json` 归属清晰、不提前制造未忽略的 `run.json`），但如果 host 期望仅第一次传 `--run <id>` 而后续省略 `--run`，则需更新 `current-run`。**解决方式**：在合并计划时确定是否总是要求显式传 `--run <id>`（与 `SKILL.md` §2 现有规则一致），还是让 `task add`/`mark` 也初始化空 `run.json` 与 `current-run`。
- **`--after` 是否允许引用尚未 `task add` 的任务 id**：严格要求被依赖任务先存在可即时捕获拼写错误；允许前向引用则对注册顺序无要求。**解决方式**：合并计划时拍板（推荐严格要求先注册被依赖任务，若需要批量乱序导入再另行扩展）。
- **单条活动事件的长度上限与敏感信息边界**：事件日志停留在本地，但大段命令输出或文件内容会令 `events.jsonl` 快速膨胀。**解决方式**：在 `shared.ts` 统一设定 `summary`（如 240 字符）与 `detail`（如 2048 字符）截断上限，并在 `events.test.ts` 验证超长输入被安全截断。
- **高负载下 `events.lock` 争用与 `worker.ts` 容错**：极端并发下若多个 monitor 同时高频输出活动行，频繁开关锁可能增加 I/O 延迟。**解决方式**：保持单次持锁仅做一次 `appendFile`；若测试发现高并发批量行争用明显，可在 `worker.ts` 同一 `data` chunk 内将多条 `AdapterActivity` 合并为一次锁内多行追加（一次 `appendFile` 写多行 `\n` 分隔记录），同时不增加复杂缓冲定时器。
- **仅更新 agy 还是同步更新 codex/claude 的 `testedVersionRange`**：本机版本为 agy 1.5.23、codex 0.173.0、claude 2.1.327，均存在版本漂移。**解决方式**：以 `FENRIR_LIVE_SMOKE=1` 实跑结果为准，仅将通过 live smoke 的版本写入 `testedVersionRange` 并同步更新 `doctor.test.ts` 与 `fake-doctor.cjs`。

## Out of scope

- `fenrir board` Web 服务、SSE 推送、HTML 界面与静态快照导出（ADR 0002 Delivery items 2 & 4）。
- GitHub Issues / GraphQL 同步、`to-spec`/`to-tickets` 与 `sop:*` 标记解析（ADR 0002 Delivery item 3）。
- 交互式看板操作（从看板派发、签字、取消任务或写 GitHub）。
- 在事件流或看板中展示模型 reasoning/thinking 文本。
- 修复无关的已有问题：#17（`dispatch` 持锁跨 `git worktree add`）、#18（测试并发进程优化）、#20（超长 prompt 传输，超出 Windows 32,767 字符限制）。
- 修改冻结的 `skills/dev-sop-herdr/`。
