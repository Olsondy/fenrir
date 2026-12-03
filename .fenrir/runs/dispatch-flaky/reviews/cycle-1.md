VERDICT: needs_changes
## Findings
- `cli/src/adapters/codex.ts:81` ([codex.ts](<worktree>/cli/src/adapters/codex.ts#L71-L86)) — medium — 当 Codex 返回仅包含空白字符的 `agent_message`（例如 `{"type":"item.completed","item":{"type":"agent_message","text":"   \n"}}\n{"type":"turn.completed"}` 且 `exitCode === 0`）时，`parseResult` 仅检查 `finalMessage.length > 0` 而未使用 `nonEmpty()`（即未 `trim()`），会错误地返回 `{ ok: true, finalMessage: "   \n" }`。与之对比，[claude.ts](<worktree>/cli/src/adapters/claude.ts#L58-L65) 和 [agy.ts](<worktree>/cli/src/adapters/agy.ts#L47-L50) 均通过 `nonEmpty()` 将纯空白文本判为失败并返回诊断信息；同时 [adapters.test.ts](<worktree>/cli/test/adapters.test.ts#L118-L156) 的跨适配器测试也只覆盖了 `""`，未覆盖纯空白文本。
- `cli/test/skills.test.ts:91` ([skills.test.ts](<worktree>/cli/test/skills.test.ts#L59-L91)) — medium — 同级测试超时遗漏与守卫测试盲区：该用例仍使用硬编码的字面量测试超时 `60_000`（而同级的 [adapters.test.ts](<worktree>/cli/test/adapters.test.ts#L390) 已改为使用 [timing.ts](<worktree>/cli/test/helpers/timing.ts#L1-L23) 导出的预算）。该用例循环执行 4 次 `helpFlags`（每次 `timeout: within(0.8)` = 24 s，最坏总耗时 96 s），若未来调整 `testTimeoutMs`，此处硬编码的 `60_000` 不会联动。同时 [timing.test.ts](<worktree>/cli/test/timing.test.ts#L35-L37) 的正则只检查了 `timeout: <number>` 和 `Date.now() + <number>`，未覆盖 Vitest `it/test(..., <number>)` 的字面量超时参数，导致该违规漏检。
- `cli/src/adapters/claude.ts:68` ([claude.ts](<worktree>/cli/src/adapters/claude.ts#L68-L73)) 与 `cli/src/adapters/agy.ts:54` ([agy.ts](<worktree>/cli/src/adapters/agy.ts#L54-L59)) — low — 当 `exitCode === 0` 但输出完全为空（`""`）或缺少终态 JSON 记录（`result` 为 `undefined`）时，两处分支均返回 `finalMessage: ""`，导致写入 `final_message_file` 的是空文件而没有“空回复”诊断；而 [codex.ts](<worktree>/cli/src/adapters/codex.ts#L85) 对 `parseResult(0, "")` 返回 `"codex returned an empty response."`，三家适配器在无终态 JSON 的空输出场景下表现不一致。
- `cli/src/adapters/claude.ts:8` ([claude.ts](<worktree>/cli/src/adapters/claude.ts#L1-L9)) — low — `text` 导入在 `parseResult` 改用 `nonEmpty` 后已无任何引用，成为本次修改遗留的未使用导入（当前 Biome 与 TypeScript 配置未阻断该项）。
- `cli/test/helpers/timing.ts:15` ([timing.ts](<worktree>/cli/test/helpers/timing.ts#L15-L17)) — low — `withinSeconds(fraction)` 使用 `Math.floor(within(fraction) / 1000)`，对满足 `0 < fraction < 1` 的较小比例（如当前预算下的 `0.01`，或若将来 `testTimeoutMs < 20_000` 时的 `0.05`）会静默返回 `"0"`，使 `fenrir watch --timeout` 从“短暂等待后超时”变为“不等待、仅检查一次”的语义。

## Verification
not run: headless mode denies commands.

对 Host 验证结果的复核：
- `pnpm lint`、`pnpm type-check`、`pnpm build`、`git diff --check` 均通过；`pnpm test` 连续 5 次全量通过（141 passed, 6 skipped）；stale-recovery 单独运行 30 次通过。
- Host 对 `timing.test.ts` 仅验证了 `timeout: 15_000` 形式的负面用例，未覆盖 `it(..., 60_000)` 形式，因而未能发现 [skills.test.ts](<worktree>/cli/test/skills.test.ts#L91) 遗留的字面量超时。
- Saturated CPU 场景未通过已按计划列为 out of scope 并追踪在 #18，不作为本次阻断项。

## Disposition (host)

All five findings verified against the code and fixed in `1ad0ca1`.

1. codex whitespace-only message counted as success (medium): fixed; `nonEmpty` decides success. Guard: the cross-adapter test covers whitespace-only messages for every vendor.
2. Literal `60_000` test timeout in `skills.test.ts`, missed by the guard (medium): fixed; the four help calls each use `within(0.2)`, the test uses the default budget. Guard: `timing.test.ts` now also rejects a numeric timeout passed after the test body; checked by hand that reintroducing `}, 60_000);` fails with `skills.test.ts:92 uses a literal wait …`.
3. claude/agy empty final message file when no result record (low): fixed; same diagnostic as codex. Guard: cross-adapter test for empty output.
4. Unused `text` import in `claude.ts` (low): removed.
5. `withinSeconds` could return "0" (low): minimum is 1 s; unit test added.

Host verification after the fixes: `pnpm lint`, `pnpm type-check`, `git diff --check` pass; scoped adapters/timing/skills tests 51 passed; full `pnpm test` twice, 147 passed, 6 skipped each.
