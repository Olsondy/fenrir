import { mkdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { detectRepo, GhError, runGh } from "../board/github.js";
import { watchRun } from "../commands/watch.js";
import {
  configuredEffort,
  configuredModel,
  loadConfig,
} from "../config/index.js";
import { appendEvent, readEvents } from "../events/log.js";
import type { BlockReason, NewEvent } from "../events/schema.js";
import { reduceTasks } from "../events/tasks.js";
import { hostUsage } from "../events/usage.js";
import { isRelativeCommandPath } from "../run/paths.js";
import { readRunOrEmpty, runDirectory, withRunLock } from "../run/store.js";
import { type MergeFacts, mergeFacts } from "./merge.js";
import { requirementFile, wakePrompt } from "./prompts.js";
import {
  attemptKeyOf,
  closingGaps,
  probeCommands,
  probeFailure,
  type Step,
  stepFromMerge,
  stepFromRun,
  type Wake,
} from "./rules.js";
import {
  beat,
  beatIntervalMs,
  type HostRecord,
  HostTakenOverError,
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

  constructor(private readonly task: SupervisorTask) {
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
    }, stopPollMs);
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
    await this.update(async (host) => {
      host.state = "blocked";
      host.reason = reason;
      host.note = note;
      host.supervisor = null;
      host.turn = null;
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
      return { host, tasks: reduceTasks(events), agents: record.agents };
    });
  }

  /** One decision and its effect; false when this supervisor is finished. */
  private async advance(): Promise<boolean> {
    const { host, tasks, agents } = await this.read();
    if (host.stop !== null) {
      await this.finish("stopped", host.stop);
      return false;
    }
    let step = stepFromRun(host, tasks, agents);
    if (!step) {
      const facts = await this.facts(host);
      if (!facts) {
        await this.pause(this.pollMs);
        return true;
      }
      const gaps = closingGaps(tasks, facts, await this.summaryLength());
      step = stepFromMerge(host, facts, gaps, this.checksSettled(facts));
    }
    return this.perform(step, host);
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
        // An answer that arrived meanwhile keeps this supervisor at work.
        return !(await this.update((next) => {
          if (next.answers.length > 0 || next.stop !== null) return false;
          next.state = "waiting-user";
          next.supervisor = null;
          return true;
        }));
      case "block":
        await this.block(step.reason, step.note);
        return false;
      case "close":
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
    const prompt = await wakePrompt(host, wake, requirement);
    const agents = "agents" in wake ? wake.agents.map(attemptKeyOf) : [];
    const delivers =
      wake.why === "news" || wake.why === "resumed" ? host.answers.length : 0;
    const before = await this.progress(host);
    const baseline = hostUsage(await readEvents(root, run));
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
    });
    await this.event({
      source: "cli",
      type: "host.turn_started",
      turn: number,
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
      next.message = result.message;
      next.denied = result.denied;
      if (!result.ok || failure) return;
      next.session_id = result.session_id ?? next.session_id;
      next.probed = true;
      if (wake.why === "brief") next.briefed = true;
      if (wake.why !== "probe" && wake.why !== "brief") next.resumed = false;
      next.delivered.push(...agents);
      next.answers.splice(0, delivers);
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
