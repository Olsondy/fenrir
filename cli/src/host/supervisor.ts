import { mkdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { type BoardOpenOptions, ensureBoard } from "../board/auto.js";
import { detectRepo, GhError, runGh } from "../board/github.js";
import { dispatch, recoverQueuedAgent } from "../commands/dispatch.js";
import { watchRun } from "../commands/watch.js";
import {
  configuredEffort,
  configuredModel,
  loadConfig,
} from "../config/index.js";
import { runLevel } from "../events/level.js";
import { appendEvent, readEvents } from "../events/log.js";
import type { BlockReason, NewEvent } from "../events/schema.js";
import { reduceTasks } from "../events/tasks.js";
import { hostSessionUsage } from "../events/usage.js";
import { isRelativeCommandPath } from "../run/paths.js";
import {
  agentSummary,
  readRunOrEmpty,
  runDirectory,
  withRunLock,
} from "../run/store.js";
import { type MergeFacts, mergeFacts, subTicketReasons } from "./merge.js";
import { requirementFile, wakePrompt } from "./prompts.js";
import {
  attemptKeyOf,
  closingGaps,
  freshReason,
  latestLink,
  needsFreshSession,
  probeCommands,
  probeFailure,
  type Step,
  stepFromChain,
  stepFromMerge,
  stepFromRun,
  type Wake,
} from "./rules.js";
import {
  beat,
  beatIntervalMs,
  type HostRecord,
  HostTakenOverError,
  type QueuedCard,
  readHost,
  updateHost,
} from "./state.js";
import { runTurn } from "./turn.js";

export interface SupervisorTask {
  root: string;
  run: string;
  /** Matches the record's `supervisor`; another value means that this one was replaced. */
  id: string;
}

/** How often the supervisor looks at GitHub, and how long GitHub may take to list checks. */
const defaultPollMs = 30_000;
const checksGraceMs = 90_000;
const stopPollMs = 1_000;
/** GitHub requests that may fail in a row before the host is blocked. */
const githubFailureLimit = 10;

export class Supervisor {
  private readonly stopping = new AbortController();
  private firstSeen = new Map<string, number>();
  private githubFailures = 0;
  private readonly pollMs: number;
  private boardDone = false;
  private boardCheck: Promise<void> = Promise.resolve();

  constructor(
    private readonly task: SupervisorTask,
    private readonly boardOptions: BoardOpenOptions = {},
  ) {
    // Only tests shorten the wait.
    const poll = Number(process.env.FENRIR_HOST_POLL_MS);
    this.pollMs = poll > 0 ? poll : defaultPollMs;
  }

  /** Changes the record, unless another supervisor owns it. */
  private update<T>(change: (host: HostRecord) => T | Promise<T>): Promise<T> {
    const { root, run, id } = this.task;
    return updateHost(root, run, (host) => {
      if (host.supervisor !== id) throw new HostTakenOverError(run);
      return change(host);
    });
  }

  private event(event: NewEvent): Promise<void> {
    return appendEvent(this.task.root, this.task.run, event);
  }

  /**
   * Shows the board once the run has a task to show, one time for each `host
   * start` or `host resume`. Never throws, and checks do not overlap.
   */
  private showBoard(): Promise<void> {
    const { root, run, id } = this.task;
    this.boardCheck = this.boardCheck.then(async () => {
      if (this.boardDone || this.stopping.signal.aborted) return;
      try {
        const host = await readHost(root, run);
        if (host?.supervisor !== id || host.stop !== null) return;
        if (host.board === null) {
          if (reduceTasks(await readEvents(root, run)).length === 0) return;
          this.boardDone = true;
          const line = await ensureBoard(root, run, this.boardOptions);
          if (line)
            await this.update((next) => {
              next.board = line;
            });
        }
        this.boardDone = true;
      } catch {
        // The run goes on without the board; an unread record is tried again.
      }
    });
    return this.boardCheck;
  }

  async supervise(): Promise<void> {
    const { root, run } = this.task;
    const pulse = setInterval(() => {
      // A missed beat is made up by the next one.
      void beat(root, run).catch(() => {});
    }, beatIntervalMs);
    const watchStop = setInterval(() => {
      void readHost(root, run)
        .then((host) => {
          if (host?.stop != null || host?.supervisor !== this.task.id)
            this.stopping.abort();
        })
        .catch(() => {});
      // A turn can run for long after it recorded the first task.
      void this.showBoard();
    }, stopPollMs);
    void this.showBoard();
    try {
      while (await this.advance()) {
        // Each pass decides from the records on disk.
      }
    } catch (error) {
      if (error instanceof HostTakenOverError) return;
      const note = error instanceof Error ? error.message : String(error);
      await this.block("error", note).catch((failure: unknown) => {
        if (!(failure instanceof HostTakenOverError)) throw failure;
      });
    } finally {
      clearInterval(pulse);
      clearInterval(watchStop);
    }
  }

  private async block(reason: BlockReason, note: string): Promise<void> {
    await this.showBoard();
    await this.update(async (host) => {
      host.resumed ||= host.turn !== null || reason === "turn-failed";
      host.state = "blocked";
      host.reason = reason;
      host.note = note;
      host.supervisor = null;
      host.turn = null;
      host.turn_news = null;
      await this.event({ source: "cli", type: "host.blocked", reason, note });
    });
  }

  private async finish(
    state: "closed" | "stopped",
    note: string | null,
  ): Promise<void> {
    await this.update(async (host) => {
      host.state = state;
      host.supervisor = null;
      host.turn = null;
      host.turn_news = null;
      host.note = note;
      await this.event({
        source: "cli",
        type: "host.closed",
        status: state === "closed" ? "done" : "stopped",
        ...(note ? { note } : {}),
      });
    });
  }

  private async read() {
    const { root, run, id } = this.task;
    // One lock, so that an answer is seen together with its task's status.
    return withRunLock(root, async () => {
      const [host, events, record] = await Promise.all([
        readHost(root, run),
        readEvents(root, run),
        readRunOrEmpty(root, run),
      ]);
      if (host?.supervisor !== id) throw new HostTakenOverError(run);
      return {
        host,
        events,
        tasks: reduceTasks(events),
        agents: record.agents,
      };
    });
  }

  /** One decision and its effect; false when this supervisor is finished. */
  private async advance(): Promise<boolean> {
    let { host, tasks, agents, events } = await this.read();
    if (host.stop !== null) {
      await this.finish("stopped", host.stop);
      return false;
    }
    // A run.json launch is committed before host.json removes its queue entry.
    // Repair that boundary before consulting the predecessor or dispatching again.
    const head = host.queue.find((entry) =>
      agents.some((agent) => agent.queue_id === entry.id),
    );
    const committed =
      head && agents.find((agent) => agent.queue_id === head.id);
    if (head && committed) {
      await this.update((next) => {
        if (!next.queue.some((entry) => entry.id === head.id)) return;
        next.queue = next.queue.filter((entry) => entry.id !== head.id);
        if (head.after !== null) next.chain = committed.task ?? null;
      });
      return true;
    }
    for (const agent of agents) {
      if (
        agent.status === "running" &&
        agent.pending_dispatch &&
        !agent.monitor_pid
      ) {
        try {
          await recoverQueuedAgent(
            this.task.root,
            this.task.run,
            agent,
            this.task.id,
          );
        } catch (error) {
          if (agent.task === host.chain)
            await this.breakChain(
              `Could not start task ${agent.task}: ${error instanceof Error ? error.message : String(error)}`,
            );
        }
        return true;
      }
    }
    if (host.resumed && agents.length > 0) {
      await watchRun(this.task.root, this.task.run, { timeout: "0" });
      ({ host, tasks, agents, events } = await this.read());
    }
    const slot = host.queue.find((entry) => entry.after === null);
    const running = agents.filter(
      (agent) =>
        agent.status === "running" &&
        tasks.some((task) => task.id === agent.task && task.branch !== null),
    );
    if (
      slot &&
      running.length <
        (await loadConfig(this.task.root)).sub_tickets.max_parallel
    ) {
      try {
        await this.startEntry(slot);
      } catch (error) {
        const recorded = (
          await readRunOrEmpty(this.task.root, this.task.run)
        ).agents.some((agent) => agent.queue_id === slot.id);
        if (!recorded)
          await this.update((next) => {
            if (!next.queue.some((entry) => entry.id === slot.id)) return;
            next.queue = next.queue.filter((entry) => entry.id !== slot.id);
            next.start_failures.push({
              task: slot.task,
              reason: error instanceof Error ? error.message : String(error),
            });
          });
      }
      return true;
    }
    if (host.chain !== null && !host.resumed) {
      const agent = latestLink(agents, host.chain);
      const message =
        agent &&
        agent.status === "succeeded" &&
        host.queue.some((entry) => entry.after !== null)
          ? await readFile(agent.final_message_file, "utf8").catch(
              (error: NodeJS.ErrnoException) => {
                if (error.code === "ENOENT") return "";
                throw error;
              },
            )
          : "";
      const chain = stepFromChain(host, agent, message);
      if (
        agent &&
        agent.status !== "running" &&
        !host.chain_results.some(
          (entry) => attemptKeyOf(entry) === attemptKeyOf(agent),
        )
      ) {
        await this.update((next) => {
          next.chain_results.push(agentSummary(agent));
        });
        return true;
      }
      if (chain.do === "break") {
        await this.breakChain(chain.reason);
        return true;
      }
      if (chain.do === "end") {
        await this.update((next) => {
          next.chain = null;
        });
        return true;
      }
      if (chain.do === "start") {
        if (!agent?.reported_at) {
          await watchRun(this.task.root, this.task.run, { timeout: "0" });
          return true;
        }
        const head = host.queue.find((entry) => entry.after !== null);
        if (!head) throw new Error("The chain has no successor.");
        try {
          await this.startEntry(head);
        } catch (error) {
          await this.breakChain(
            `Could not start task ${head.task}: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
        return true;
      }
    }
    const firstLines = new Map<string, string>();
    for (const agent of [...host.chain_results, ...agents]) {
      if (
        agent.status !== "succeeded" ||
        host.delivered.includes(attemptKeyOf(agent))
      )
        continue;
      const message = await readFile(agent.final_message_file, "utf8").catch(
        (error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return "";
          throw error;
        },
      );
      firstLines.set(
        attemptKeyOf(agent),
        message
          .split(/\r?\n/)
          .find((line) => line.trim())
          ?.trim() ?? "",
      );
    }
    let step = stepFromRun(
      host,
      tasks,
      agents,
      firstLines,
      freshReason(events),
    );
    if (!step) {
      const facts = await this.facts(host);
      if (!facts) {
        await this.pause(this.pollMs);
        return true;
      }
      const gaps = closingGaps(tasks, facts, await this.summaryLength());
      gaps.push(...(await subTicketReasons(this.task.root, host, tasks)));
      step = stepFromMerge(host, facts, gaps, this.checksSettled(facts));
    }
    return this.perform(step, host);
  }

  private startEntry(entry: QueuedCard): Promise<string> {
    return dispatch(
      {
        run: this.task.run,
        task: entry.task,
        role: entry.role,
        branch: entry.branch,
        promptFile: entry.promptFile,
        ...(entry.from === undefined ? {} : { from: entry.from }),
        ...(entry.resume === undefined ? {} : { resume: entry.resume }),
        ...(entry.newSession === undefined
          ? {}
          : { newSession: entry.newSession }),
        ...(entry.attachDiff === undefined
          ? {}
          : { attachDiff: entry.attachDiff }),
      },
      this.task.root,
      { id: entry.id, supervisor: this.task.id },
    );
  }

  private async breakChain(reason: string): Promise<void> {
    await this.update((host) => {
      host.queue_break = {
        reason,
        tasks: host.queue
          .filter((entry) => entry.after !== null)
          .map((entry) => entry.task),
      };
      host.queue = host.queue.filter((entry) => entry.after === null);
      host.chain = null;
    });
  }

  private async perform(step: Step, host: HostRecord): Promise<boolean> {
    switch (step.do) {
      case "wake":
        return this.turn(host, step.wake);
      case "wait":
        if (host.state !== step.state)
          await this.update((next) => {
            next.state = step.state;
          });
        if (step.state === "waiting-checks") await this.pause(this.pollMs);
        else
          await watchRun(this.task.root, this.task.run, { timeout: "1" }).then(
            // With nothing left to report, watch returns at once.
            (result) => (result.code === 3 ? undefined : this.pause(200)),
          );
        return true;
      case "ask":
        // The question can be the first task, and this process ends here.
        await this.showBoard();
        // An answer that arrived meanwhile keeps this supervisor at work.
        return !(await this.update(async (next) => {
          if (
            next.answers.length > 0 ||
            next.stop !== null ||
            next.queue.length > 0 ||
            (await readRunOrEmpty(this.task.root, this.task.run)).agents.some(
              (agent) => agent.status === "running",
            )
          )
            return false;
          next.state = "waiting-user";
          next.supervisor = null;
          return true;
        }));
      case "block":
        await this.block(step.reason, step.note);
        return false;
      case "close":
        await this.showBoard();
        await this.finish("closed", null);
        return false;
    }
  }

  private async pause(ms: number): Promise<void> {
    await sleep(ms, undefined, { signal: this.stopping.signal }).catch(
      () => {},
    );
  }

  /** Merge facts, or null when GitHub did not answer this time. */
  private async facts(host: HostRecord): Promise<MergeFacts | null> {
    const { root } = this.task;
    try {
      const facts = await mergeFacts({
        root,
        branch: host.branch,
        base: host.base,
        baseCommit: host.base_commit,
        head: host.head,
        gh: (await detectRepo(root)) ? runGh(root) : null,
      });
      this.githubFailures = 0;
      if (facts.head !== host.head)
        await this.update((next) => {
          next.head = facts.head;
        });
      return facts;
    } catch (error) {
      if (!(error instanceof GhError)) throw error;
      this.githubFailures += 1;
      if (
        this.githubFailures >= githubFailureLimit ||
        error.kind === "missing" ||
        error.kind === "auth"
      )
        throw error;
      return null;
    }
  }

  private checksSettled(facts: MergeFacts): boolean {
    if (!facts.pr) return true;
    const seen = this.firstSeen.get(facts.pr.head) ?? Date.now();
    this.firstSeen.set(facts.pr.head, seen);
    return Date.now() - seen >= Math.min(checksGraceMs, this.pollMs * 3);
  }

  private async summaryLength(): Promise<number | null> {
    const file = join(
      runDirectory(this.task.root, this.task.run),
      "summary.md",
    );
    return readFile(file, "utf8").then(
      (content) => content.trim().length,
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return null;
        throw error;
      },
    );
  }

  /** What a turn can change: the run's records by the host, and the branch. */
  private async progress(host: HostRecord): Promise<string> {
    const { root, run } = this.task;
    const events = (await readEvents(root, run)).filter(
      (event) => !event.type.startsWith("host."),
    );
    const { head, dirty } = await mergeFacts({
      root,
      branch: host.branch,
      base: host.base,
      baseCommit: host.base_commit,
      head: host.head,
      gh: null,
    });
    return JSON.stringify([
      events.length,
      head,
      dirty,
      await this.summaryLength(),
    ]);
  }

  private async turn(host: HostRecord, wake: Wake): Promise<boolean> {
    const { root, run } = this.task;
    const config = await loadConfig(root);
    if (!config.host)
      throw new Error("The host section was removed from .fenrir/config.yaml.");
    const command = config.agents[config.host.kind].command;
    const requirement = await readFile(
      join(root, requirementFile(run)),
      "utf8",
    );
    const events = await readEvents(root, run);
    if (!host.fresh && (wake.why === "news" || wake.why === "resumed")) {
      const plan = await readFile(
        join(runDirectory(root, run), "plan.md"),
        "utf8",
      ).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return "";
        throw error;
      });
      const check = await readFile(
        join(runDirectory(root, run), "check.md"),
        "utf8",
      ).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return "";
        throw error;
      });
      if (
        needsFreshSession(host, events, plan.trim().length, check.trim().length)
      ) {
        await this.update((next) => {
          next.fresh = true;
          next.session_id = null;
        });
        host.fresh = true;
        host.session_id = null;
      }
    }
    if (host.fresh)
      wake = {
        why: "fresh",
        reason: freshReason(events),
        agents: "agents" in wake ? wake.agents : [],
        ...("running" in wake ? { running: wake.running } : {}),
      };
    const prompt = await wakePrompt(host, wake, requirement, runLevel(events));
    const agents = "agents" in wake ? wake.agents.map(attemptKeyOf) : [];
    const delivers =
      wake.why === "news" || wake.why === "resumed" || wake.why === "fresh"
        ? host.answers.length
        : 0;
    const deliveredBreak =
      wake.why === "news" || wake.why === "resumed" || wake.why === "fresh"
        ? host.queue_break
        : null;
    const startFailures = "agents" in wake ? host.start_failures : [];
    const before = await this.progress(host);
    const baseline = host.fresh ? undefined : hostSessionUsage(events);
    const number = host.turns + 1;
    const settings = {
      launch_args: config.host.launch_args,
      ...(config.host.model === undefined ? {} : { model: config.host.model }),
      ...(config.host.effort === undefined
        ? {}
        : { effort: config.host.effort }),
    };
    const model = configuredModel(config.host.kind, settings);
    const effort = configuredEffort(config.host.kind, settings);
    const logs = join(runDirectory(root, run), "logs");
    await mkdir(logs, { recursive: true });
    await this.update((next) => {
      next.state = "running";
      next.turns = number;
      next.turn_news = { turn: number, agents, queue_break: deliveredBreak };
      if ("agents" in wake) {
        for (const agent of wake.agents) {
          if (
            !next.chain_results.some(
              (entry) => attemptKeyOf(entry) === attemptKeyOf(agent),
            )
          )
            next.chain_results.push(agentSummary(agent));
        }
      }
    });
    await this.event({
      source: "cli",
      type: "host.turn_started",
      turn: number,
      ...(host.fresh ? { fresh: true } : {}),
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
    });
    const result = await runTurn({
      root,
      run,
      host: config.host,
      command: isRelativeCommandPath(command)
        ? resolve(root, command)
        : command,
      session: host.session_id,
      prompt,
      log: join(logs, `host-${number}.log`),
      ...(baseline ? { baseline } : {}),
      signal: this.stopping.signal,
      onStart: (pid) => {
        // A lost pid only makes a later resume less careful.
        void this.update((next) => {
          if (next.turns !== number || next.turn_news?.turn !== number) return;
          next.turn = { pid, at: new Date().toISOString() };
        }).catch(() => {});
      },
    });
    await this.event({
      source: "cli",
      type: "host.turn_ended",
      turn: number,
      status: result.ok ? "succeeded" : "failed",
      ...(result.model ? { model: result.model } : {}),
      ...(result.usage ? { usage: result.usage } : {}),
    });
    // Agents report through the host here; nobody else watches this run.
    for (const _ of agents) await watchRun(root, run, { timeout: "0" });
    const changed = (await this.progress(host)) !== before;
    const failure =
      wake.why === "probe" && result.ok
        ? probeFailure(result, probeCommands(run, host.branch))
        : null;
    await this.update((next) => {
      next.turn = null;
      next.turn_news = null;
      next.message = result.message;
      next.denied = result.denied;
      if (!result.ok || failure) return;
      next.session_id = result.session_id ?? next.session_id;
      next.probed = true;
      if (wake.why === "brief") next.briefed = true;
      if (wake.why !== "probe" && wake.why !== "brief") next.resumed = false;
      next.delivered.push(...agents);
      next.chain_results = next.chain_results.filter(
        (agent) => !agents.includes(attemptKeyOf(agent)),
      );
      next.answers.splice(0, delivers);
      for (const failure of startFailures) {
        const index = next.start_failures.findIndex(
          (entry) =>
            entry.task === failure.task && entry.reason === failure.reason,
        );
        if (index >= 0) next.start_failures.splice(index, 1);
      }
      if (JSON.stringify(next.queue_break) === JSON.stringify(deliveredBreak))
        next.queue_break = null;
      next.fresh = false;
      if (wake.why === "checks")
        next.checks_reported = wake.facts.pr?.head ?? null;
      next.reminders =
        wake.why === "reminder" && !changed ? next.reminders + 1 : 0;
    });
    if (this.stopping.signal.aborted) return true;
    if (!result.ok) {
      await this.block(
        "turn-failed",
        `The host's turn failed: ${result.message.slice(-1000)}`,
      );
      return false;
    }
    if (failure) {
      await this.block("preflight", failure);
      return false;
    }
    return true;
  }
}
