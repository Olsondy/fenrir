## Result

- **met**：三个 `createActivityParser()` stub 已替换，包含活动分类、状态、单行摘要及思考内容过滤。
- **met**：录制测试精确断言 Codex 8 条活动、Claude 5 条、agy success/command 各 3 条、failure 为 `[]`，并加入 Codex file-change guard。
- **met**：补齐无效输入、CR、多行消息、交错 delta、parser 状态隔离测试。
- **met**：agy argv 改为 `stream-json`；session/result 解析兼容流式、旧 JSON、pretty-printed JSON 和不完整尾行。
- **met**：fixture 文件已重命名、引用及 README 已更新。
- **met**：保留空回复测试，移除 agy 碎片日志测试豁免；live smoke 增加 activity 断言。
- **not met**：无法确认测试通过，验证命令均被沙箱阻止。
- 本 worker 未修改固定接口、`testedVersionRange`、fake-agent 或其他归属文件。

## Changes

- `codex.ts`：实现无状态 activity parser。
- `claude.ts`：按 content block 顺序解析消息、工具调用及结果。
- `agy.ts`：实现独立 delta 缓冲、工具活动及流式结果解析。
- `shared.ts`：共享安全 JSON 解析、单行摘要和首个非空行 helper。
- `adapters.test.ts`：更新 argv、录制列表、边界及兼容测试、live smoke 断言。
- `fixtures/adapters/`：旧录制改为 `agy-json-*`，流式录制改为 `agy-success/failure/command`，更新 README。

## Verification

| 命令 | 结果 |
|---|---|
| `pnpm --dir cli exec vitest run test/adapters.test.ts` | 启动失败，未执行测试 |
| `pnpm lint` | 启动失败，未执行 lint |
| `pnpm type-check` | 启动失败，未执行类型检查 |

三条命令均因无法读取工作区外的 pnpm `config/config.yaml`，返回 `EPERM`。

Biome `format --write` 已对所属 5 个 TypeScript 文件执行成功。Live smoke 按要求未运行。

## Blocked or open

- Host 需运行上述三条验证命令。
- `git mv` 因 Git index 位于可写范围外而失败；已完成工作区内文件重命名，尚未暂存。
- 未安装依赖、提交、推送或部署。