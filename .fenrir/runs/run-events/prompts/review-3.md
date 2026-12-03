# Review: feat/run-events, cycle 3

Base branch: `main`. Worktree: this directory, branch `feat/run-events`. Working tree clean (`git status --short` empty).

## Review inputs

The host wrote, from the committed branch:

- `.fenrir-review/commits.txt`: `git log main..HEAD`
- `.fenrir-review/cycle-3.diff`: `git diff main...HEAD` (the whole change under review)
- `.fenrir-review/cycle-3-fixes.diff`: only the commit that addresses cycle 2 (`f3820f6`)
- `.fenrir-review/adr-0002.md`: ADR 0002, which this branch implements (still in its own PR, so not on `main` yet)

`.fenrir-review/` is git-ignored review input, not part of the change. Read the diff, then any repository files you need for context.

**Do not run any commands**, including `git status`: headless mode denies them and the turn then ends with an empty response. The host confirmed `git status --short` is empty; that replaces the role's first step. Read files only. Under `## Verification`, report "not run: headless mode denies commands" and review the host's results below instead.

The full diff is about 150 KB: read it in parts (for example 800 lines at a time) until the end.

Review author: most source was written by the host (Claude); the activity parsers in `cli/src/adapters/{agy,claude,codex,shared}.ts` and `cli/test/adapters.test.ts` by Codex. You are a different vendor from both.

## Previous findings (cycle 2) and host disposition

You are a fresh session. Cycle 1 raised 7 findings, all confirmed fixed by cycle 2. Cycle 2 raised the 2 findings below. The user asked for this third cycle because the cycle 2 fix changes the event order at agent exit. Check both findings first (fixed or still open), with `cycle-3-fixes.diff`, then review the whole diff for regressions, especially the exit path in `cli/src/run/worker.ts`, the failed-start path in `cli/src/commands/dispatch.ts` and `reduceTasks` in `cli/src/events/tasks.ts`.

### Cycle 2 findings as reported

- `cli/src/run/worker.ts:165-172` — high — 正常完成路径（以及 `185-190` 行的 `.catch()` 失败路径）在 `events.exited(...)` 和 `await drain(task, events)` **之前**就调用了 `await updateAgent(...)` 更新 `run.json` 的终态。当 `fenrir watch` 并发轮询运行（标准用法：`dispatch` 后立即 `watch`）时，`updateAgent` 释放 `state.lock` 后、`drain` 将剩余 `agent.activity` 和 `agent.exited` 刷新到 `events.jsonl` 之前，[watch.ts](<repo>/.worktree/feat/run-events/cli/src/commands/watch.ts#L132-L144) 会立即观察到 `status !== "running" && reported_at === null` 并向 `events.jsonl` 写入 `agent.reported` 然后返回，导致两个直接故障：
  1. `events.jsonl` 中 `agent.reported` 排在 `agent.exited`（甚至末尾未排空的 `agent.activity`）之前，违反验收标准 1 的生命周期顺序；
  2. `watch` 提前返回后，若 host 立即执行 `fenrir task set <task> done`（或 `rework`/`failed`/`dropped`）写入 `task.status`，随后 monitor 的 `drain` 才落盘迟到的 `agent.exited`，[tasks.ts](<repo>/.worktree/feat/run-events/cli/src/events/tasks.ts#L1448-L1460) 的 `reduceTasks()` 按序重放时会把已确认的任务状态回退覆盖为 `checking`，并阻断依赖它的 `--after` 任务转为 `ready`。
  此外，[dispatch.test.ts](<repo>/.worktree/feat/run-events/cli/test/dispatch.test.ts#L260-L271) 的 `completed()` 仅等待 `run.json` 离开 `running`，紧接着读取 `events.jsonl` 或 `agent.log`（第 `715-719` 行检查 `drain()` 写入的失败提示）在高负载下同样与未完成的 `drain()` 存在竞态。应在这两条路径中先执行 `events.exited(...)` 与 `await drain(task, events)`（并在 `drain()` 中吞掉 `appendFile(task.agent.log, ...)` 的罕见异常以免阻塞状态提交），再调用 `updateAgent(...)` 发布终态；同时补充并发 `watch` 下的顺序测试。
- `cli/src/commands/dispatch.ts:307-335` — low — 写入 `agent.dispatched`（第 `308` 行）与 `startWorker(task)`（第 `318` 行）共用同一个 `try/catch`，当 `appendEvent(..., "agent.dispatched")` 本身失败时，`startWorker` 从未运行且日志中并无 `agent.dispatched`，但 `catch` 块仍会调用 [dispatch.ts](<repo>/.worktree/feat/run-events/cli/src/commands/dispatch.ts#L162-L182) 的 `recordFailedStart`：若写入故障是瞬时的，会在 `events.jsonl` 中写出一条缺少前置 `agent.dispatched` 的孤儿 `agent.exited`；若日志持续不可写（如目录冲突或权限错误），会再次失败并把原本的 `agent.dispatched` 写入错误包装为令人误解的 `AggregateError`（`the event log could not record the failed start`）。应仅在 `agent.dispatched` 写入成功后再在 `catch` 中调用 `recordFailedStart`。


### Disposition

| # | Finding | Disposition |
| --- | --- | --- |
| 1 | high: run.json publishes the end before `agent.exited` is written; a concurrent watch logs `agent.reported` first, and a late exit can reset a task the host already decided | fixed: monitor and failed dispatch write the exit events before the final state write; the reducer moves a task to `checking` only while it is `running`; tests: late exit after `done`, watch running during the agent |
| 2 | low: failed `agent.dispatched` write leads to an orphan `agent.exited` or a misleading combined error | fixed: the failed-start exit is written only after a recorded dispatch; test with an unwritable log |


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
- `pnpm test` after the cycle 2 fixes: 10 files, 221 passed, 6 skipped (live tests skipped without `FENRIR_LIVE_SMOKE`).
- `cli/test/events.test.ts` concurrency test: 20 processes × 25 events of ~3 KB each, all 500 lines whole and valid (Windows; CI covers Ubuntu).
- Live smoke `FENRIR_LIVE_SMOKE=1 … test/adapters.test.ts`: claude 2.1.327, codex 0.173.0, agy 1.5.23 each run and resume with a session id, ≥ 1 parsed activity and the final message. The codex run first failed with `spawn codex ENOENT` because the live test spawned without `resolveCommand`; fixed in the last commit, then passed.
- Real dispatch with the new build (agy 1.5.23, planner role, read-only prompt): the event log showed `agent.dispatched`, `agent.started`, `agent.session` after 7 s, two `read_file` tool activities started/completed, one `message`, `agent.exited` succeeded, `agent.reported`, in that order and while the agent ran.
- `fenrir doctor` with the new build: no version drift warnings.
- This run's own tasks and phases are recorded with the new `fenrir task` / `fenrir mark`; this review is dispatched with `--task review-3`.

## Output

Follow your role instructions: the first line is `VERDICT: passed` or `VERDICT: needs_changes`, then the sections. Look especially for: ordering or duplicate lifecycle events (resume, spawn failure, stale recovery), concurrency between monitors, watch and host commands, task-status derivation mistakes, Windows/POSIX path handling in `--ref` and `.gitignore`, behavior changes for existing runs, parser cases that throw or emit reasoning, and gaps between `docs/cli.md`, the skill and the code.
