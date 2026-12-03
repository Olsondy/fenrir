# Review: feat/run-events, cycle 2

Base branch: `main`. Worktree: this directory, branch `feat/run-events`. Working tree clean (`git status --short` empty).

## Review inputs

The host wrote, from the committed branch:

- `.fenrir-review/commits.txt`: `git log main..HEAD`
- `.fenrir-review/cycle-2.diff`: `git diff main...HEAD` (the whole change under review)
- `.fenrir-review/cycle-2-fixes.diff`: only the commit that addresses cycle 1 (`6fec9c6`)
- `.fenrir-review/adr-0002.md`: ADR 0002, which this branch implements (still in its own PR, so not on `main` yet)

`.fenrir-review/` is git-ignored review input, not part of the change. Read the diff, then any repository files you need for context.

**Do not run any commands**, including `git status`: headless mode denies them and the turn then ends with an empty response. The host confirmed `git status --short` is empty; that replaces the role's first step. Read files only. Under `## Verification`, report "not run: headless mode denies commands" and review the host's results below instead.

The full diff is about 150 KB: read it in parts (for example 800 lines at a time) until the end.

Review author: most source was written by the host (Claude); the activity parsers in `cli/src/adapters/{agy,claude,codex,shared}.ts` and `cli/test/adapters.test.ts` by Codex. You are a different vendor from both.

## Previous findings (cycle 1) and host disposition

You are a fresh session; cycle 1 was reviewed by another session. Check every finding below first (fixed or still open), then review the whole diff.

### Cycle 1 findings as reported

- `cli/src/commands/dispatch.ts:234-235` — high — 当 `.fenrir/runs/` 中存在任意一个仅有 host 记录（执行过 `fenrir mark` 或 `fenrir task add`、尚未 `dispatch` 因而没有 `run.json`）的 run 目录时，对**其他任何 run** 执行 `fenrir dispatch` 都会失败崩溃。[dispatch.ts](<repo>/.worktree/feat/run-events/cli/src/commands/dispatch.ts#L234-L235) 遍历所有 run 目录检查 worktree 冲突时直接调用 `await readRun(root, entry.name)`，没有像 [dispatch.ts](<repo>/.worktree/feat/run-events/cli/src/commands/dispatch.ts#L192-L195) 或 [status.ts](<repo>/.worktree/feat/run-events/cli/src/commands/status.ts#L47-L50) 那样对 `isMissingRun(error)` 降级为空记录，导致抛出 `Cannot read run "<other>"` 并以 exit 1 中止。
- `cli/src/run/worker.ts:166-192` — high — 首次 dispatch（`sessionId` 初始为 `null`）时，如果在 `started = true`（第 183 行）之后、`await pending`（第 191 行，等待 `updateAgent` 拿锁写 `run.json`）完成之前，子进程 stdout 就输出了包含 session id 的首行（例如 `thread.started` / `system` / `init`），会导致 `agent.session` **乱序且重复写入**。[worker.ts](<repo>/.worktree/feat/run-events/cli/src/run/worker.ts#L166-L174) 的 `data` 回调会因为 `started === true` 直接调用 `events.session(discovered)`（而 [worker.ts](<repo>/.worktree/feat/run-events/cli/src/run/worker.ts#L39-L49) 的 `session()` 绕过 `held` 队列直接入队，排到了 `agent.started` 之前）并改写外层共享变量 `sessionId`；随后 `await pending` 完成，第 192 行调用 `events.started(child.pid ?? null, sessionId)` 时又因 `sessionId` 非空再次写入第二条 `agent.session`。这同时违反验收标准 1 的事件顺序与 `docs/cli.md` 中 `agent.session` 每 attempt 仅写一次的契约。
- `cli/src/commands/dispatch.ts:299-315` — high — 当子进程 spawn 失败（例如缺失二进制触发 `ENOENT`，对应 [dispatch.test.ts](<repo>/.worktree/feat/run-events/cli/test/dispatch.test.ts#L502-L513)）或 monitor 启动阶段抛错（如 `resolveCommand` 报错）时，`events.jsonl` 会对同一 attempt **重复写入两条 `agent.exited`**，且 `ENOENT` 路径下还会对根本未启动的进程记录 `agent.started` (`pid: null`)。具体流程：[worker.ts](<repo>/.worktree/feat/run-events/cli/src/run/worker.ts#L192) 在 `spawnError` 非空时仍调用 `events.started(null, sessionId)`，接着第 214 行（或外层 `.catch` 第 232 行）调用 `events.exited("failed", null)` 并通过 IPC 发送 `{ error }`；[dispatch.ts](<repo>/.worktree/feat/run-events/cli/src/commands/dispatch.ts#L299-L314) 捕获 `startWorker` 拒绝后又无条件追加一次 `agent.exited`。[dispatch.test.ts](<repo>/.worktree/feat/run-events/cli/test/dispatch.test.ts#L502-L513) 未校验该路径的 `events.jsonl` 因而未发现此问题。
- `cli/test/dispatch.test.ts` — medium — 缺少针对决策 6（事件日志写失败容错）的测试覆盖。[worker.ts](<repo>/.worktree/feat/run-events/cli/src/run/worker.ts#L34-L36) 与 [watch.ts](<repo>/.worktree/feat/run-events/cli/src/commands/watch.ts#L64-L75) 专门实现了“当 `events.jsonl` 写入失败时，monitor 不中断 agent 且只在 `agent.log` 报告一次；`watch` 仍正常返回完成结果并在 stderr 打印 warning”，但当前 [dispatch.test.ts](<repo>/.worktree/feat/run-events/cli/test/dispatch.test.ts) 和 [events.test.ts](<repo>/.worktree/feat/run-events/cli/test/events.test.ts) 没有任何用例覆盖不可写事件日志（例如将 `events.jsonl` 预置为目录）时的两条容错路径。
- `cli/src/commands/task.ts:51-58` — low — `--ref` 允许指向项目根目录本身（`samePath(root, file)`），导致 `relative(root, file)` 返回 `""` 并向事件日志写入 `ref: ""`（例如在根目录运行 `fenrir task set ... --ref .`）。[task.ts](<repo>/.worktree/feat/run-events/cli/src/commands/task.ts#L51-L58) 应与 `projectFile` 一致仅接受项目内部路径（`!isInside(root, file)`），或在允许根目录时规范化为 `"."` 而非空字符串，避免 `event.ref ?? task.ref` 用 `""` 覆盖已有有效 `ref`。
- `cli/src/adapters/codex.ts:125-140` — low — Codex `file_change` 完成事件硬编码了 `state: "completed"`，忽略了上方 [codex.ts](<repo>/.worktree/feat/run-events/cli/src/adapters/codex.ts#L106-L110) 已根据 `item.status === "failed" || item.error != null` 计算出的 `state`。当 Codex 的 `file_change` 失败时会被误报为 `completed`。
- `docs/cli.md:271-272` — low — [cli.md](<repo>/.worktree/feat/run-events/docs/cli.md#L271-L272) 写着 `task` 和 `mark` “They validate under the state lock.”，但 [task.ts](<repo>/.worktree/feat/run-events/cli/src/commands/task.ts#L146-L167) 中 `mark` 仅做静态枚举校验并直接 `appendEvent`，并未获取 `withRunLock`（实际上也不需要锁）。建议将文档收窄为 `task add` 与 `task set` 在状态锁下校验。


### Disposition

| # | Finding | Disposition |
| --- | --- | --- |
| 1 | high: a run with only host records breaks dispatch of other runs | fixed: `readRunOrEmpty` in `cli/src/run/store.ts`, used by dispatch for every run; test "dispatches while another run has only host records" |
| 2 | high: `agent.session` before `agent.started` and twice when the id arrives during the startup state write | fixed: `cli/src/events/attempt.ts` orders and deduplicates per attempt; `cli/test/attempt.test.ts` covers each call order |
| 3 | high: spawn failure logs `agent.started` (pid null) and two `agent.exited` | fixed: no start record without a spawn; dispatch writes `agent.exited` only when the monitor did not; missing-binary test asserts `dispatched, exited` |
| 4 | medium: no test for event-log write failure | fixed: test makes `events.jsonl` unwritable mid-run; agent succeeds, agent log notes the failure, watch returns the completion with a stderr warning |
| 5 | low: `--ref .` stores `""` | fixed: `--ref` must be strictly inside the project; test added |
| 6 | low: codex failed `file_change` reported as completed | fixed; guard test added |
| 7 | low: docs say `mark` validates under the lock | fixed in `docs/cli.md` |
| — | suggestion: assert `events.jsonl` untracked in the `runs.track: true` dispatch test | done |


Guard for 2 and 3: `expectLifecycle` in `cli/test/dispatch.test.ts` checks order, exactly one dispatch and exit, and at most one start, session and report per attempt.

## Plan summary

Goal: ADR 0002 delivery item 1. Every run writes `.fenrir/runs/<id>/events.jsonl` (CLI lifecycle, normalized agent activity while agents run, host task and phase records); the host records tasks and phases with `fenrir task` / `fenrir mark`; agy streams with `--output-format stream-json`. This is the data layer a later read-only board will read.

Key decisions (signed off by the user):

1. Events: one JSON line per event with `at`, `run`, `source` (`cli`/`agent`/`host`), `type`; zod schema in `cli/src/events/schema.ts`. Each event is a single write in append mode with no lock, so many monitors can write concurrently; readers skip lines that do not parse. Host commands validate under the existing state lock.
2. The event log never reaches Git: a `.gitignore` containing `events.jsonl` is created beside it. `runs.track: true` must still leave `info/exclude` unchanged (existing test).
3. Task status: `planned`/`ready` derived from `--after` dependencies; a dispatch with `--task` → `running`; any agent exit → `checking` (only the host sets `done`/`rework`/`failed`); `fenrir task set` sets the rest. `failed`/`dropped` need `--note`. `--ref` is stored project-relative.
4. Agent records gain `attempt` (1, +1 per resume) and `task`; a resume stays on its task. `watch`'s JSON output is unchanged.
5. Adapters gain `createActivityParser()` (a factory, because agy streams message text as deltas across lines). Activity kinds `command`/`file_change`/`tool`/`message`, optional `item` and `state`. Reasoning/thinking text is never emitted. On Windows claude runs commands through the `PowerShell` tool.
6. Event-log write failures never fail an agent or a watch completion: the monitor notes it once in the agent log, watch prints a stderr warning. `run.json` stays authoritative. Host commands (`task`, `mark`) and the dispatch event fail loudly.
7. Skill (`skills/fenrir/SKILL.md` §2.1): when the host marks phases, registers tasks, passes `--task`, and sets statuses.

Acceptance criteria:

1. Fake-agent dispatch with `--task` writes `agent.dispatched`, `agent.started`, `agent.session`, ≥ 1 `agent.activity`, `agent.exited` in order; watch adds `agent.reported`; stale recovery writes `agent.exited` with `recovered: true`; a resume is attempt 2 on the same task.
2. Each recorded fixture yields the expected activity; reasoning, unknown and malformed lines yield `[]`; agy deltas become one message.
3. agy session/result parsing works on the new stream fixtures and the old json fixtures.
4. `task add/set`, `mark`, `dispatch --task` reject invalid input with exit 1.
5. 20 concurrent writer processes produce only complete, valid lines.
6. Runs without `events.jsonl` keep working; status output unchanged for runs without tasks.
7. With `runs.track: true`, `events.jsonl` is not listed by `git ls-files --others --exclude-standard`.
8. Live smoke on real CLIs before tested version pins change.
9. Lint, type-check, tests, build, `git diff --check` pass; CI on Ubuntu and Windows.

Out of scope: the board UI and GitHub tickets (later deliveries); long-input transport (#20); path scrubbing of tracked run files beyond keeping `events.jsonl` out of Git (#21); the state lock across `git worktree add` (#17); load tests (#18).

## Host verification (Windows 11, Node 22.20, on this branch's content)

- `pnpm lint`, `pnpm type-check`, `pnpm build`, `git diff --check`: pass.
- `pnpm test` after the cycle 1 fixes: 10 files, 218 passed, 6 skipped (live tests skipped without `FENRIR_LIVE_SMOKE`).
- `cli/test/events.test.ts` concurrency test: 20 processes × 25 events of ~3 KB each, all 500 lines whole and valid (Windows; CI covers Ubuntu).
- Live smoke `FENRIR_LIVE_SMOKE=1 … test/adapters.test.ts`: claude 2.1.327, codex 0.173.0, agy 1.5.23 each run and resume with a session id, ≥ 1 parsed activity and the final message. The codex run first failed with `spawn codex ENOENT` because the live test spawned without `resolveCommand`; fixed in the last commit, then passed.
- Real dispatch with the new build (agy 1.5.23, planner role, read-only prompt): the event log showed `agent.dispatched`, `agent.started`, `agent.session` after 7 s, two `read_file` tool activities started/completed, one `message`, `agent.exited` succeeded, `agent.reported`, in that order and while the agent ran.
- `fenrir doctor` with the new build: no version drift warnings.
- This run's own tasks and phases are recorded with the new `fenrir task` / `fenrir mark`; this review is dispatched with `--task review-2`.

## Output

Follow your role instructions: the first line is `VERDICT: passed` or `VERDICT: needs_changes`, then the sections. Look especially for: ordering or duplicate lifecycle events (resume, spawn failure, stale recovery), concurrency between monitors, watch and host commands, task-status derivation mistakes, Windows/POSIX path handling in `--ref` and `.gitignore`, behavior changes for existing runs, parser cases that throw or emit reasoning, and gaps between `docs/cli.md`, the skill and the code.
