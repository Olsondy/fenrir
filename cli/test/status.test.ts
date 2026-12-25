import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { status, usageLine } from "../src/commands/status.js";
import { appendEvent, eventsFile } from "../src/events/log.js";
import {
  type AgentRecord,
  readRun,
  updateAgent,
  writeRun,
} from "../src/run/store.js";
import { setupDispatchProject } from "./helpers/dispatch-project.js";

describe("status agent effort", () => {
  const project = setupDispatchProject();
  it("omits a missing level, reads a legacy level as lite and shows a later change", async () => {
    await writeRun(project.root, { id: "test", agents: [] });
    const before = await status({ run: "test" }, project.root);
    expect(before.split("\n")[1]).not.toContain("Level:");
    expect(
      JSON.parse(await status({ run: "test", json: true }, project.root)),
    ).not.toHaveProperty("level");
    await writeFile(
      eventsFile(project.root, "test"),
      `${JSON.stringify({
        source: "cli",
        type: "host.started",
        run: "test",
        at: "2026-01-01T00:00:00.000Z",
        branch: "feat/test",
        resumed: false,
        level: "light",
      })}\n`,
    );
    expect(
      (await status({ run: "test" }, project.root)).split("\n").slice(0, 2),
    ).toEqual(["Run: test", "Level: lite"]);
    expect(
      JSON.parse(await status({ run: "test", json: true }, project.root)),
    ).toHaveProperty("level", "lite");
    await appendEvent(project.root, "test", {
      source: "host",
      type: "phase.marked",
      phase: "review",
      level: "full",
    });
    await appendEvent(project.root, "test", {
      source: "cli",
      type: "host.started",
      branch: "feat/test",
      resumed: true,
    });
    expect((await status({ run: "test" }, project.root)).split("\n")[1]).toBe(
      "Level: full",
    );
    expect(
      JSON.parse(await status({ run: "test", json: true }, project.root)),
    ).toHaveProperty("level", "full");
  });
  const agent: AgentRecord = {
    name: "agent-1",
    role: "worker",
    kind: "codex",
    session_id: null,
    pid: null,
    worktree: "",
    log: "agent.log",
    status: "succeeded",
    exit_code: 0,
    started_at: "2026-01-01T00:00:00.000Z",
    ended_at: "2026-01-01T00:00:01.000Z",
    final_message_file: "reply.txt",
    reported_at: null,
  };

  it("shows HOME only when an attempt uses one and omits the JSON key for default accounts", async () => {
    await writeRun(project.root, { id: "test", agents: [agent] });
    expect(
      (await status({ run: "test" }, project.root)).split("\n")[1],
    ).not.toContain("HOME");
    expect(
      JSON.parse(await status({ run: "test", json: true }, project.root))
        .agents[0],
    ).not.toHaveProperty("home");
    await writeRun(project.root, {
      id: "test",
      agents: [
        { ...agent, home: "work" },
        { ...agent, name: "agent-2", home: null },
      ],
    });
    const lines = (await status({ run: "test" }, project.root)).split("\n");
    expect(lines[1]?.split("\t").slice(3, 6)).toEqual([
      "MODEL",
      "HOME",
      "STATUS",
    ]);
    expect(lines[2]?.split("\t")[4]).toBe("work");
    expect(lines[3]?.split("\t")[4]).toBe("-");
    const data = JSON.parse(
      await status({ run: "test", json: true }, project.root),
    );
    expect(data.agents[0].home).toBe("work");
    expect(data.agents[1]).not.toHaveProperty("home");
  });

  it.each(["claimed", "failed"])(
    "keeps an unclaimed launch recoverable, hides it from status and removes it when %s",
    async (outcome) => {
      const prompt = "private queued prompt";
      await writeRun(project.root, {
        id: "test",
        agents: [
          {
            ...agent,
            status: "running",
            queue_id: "queue-entry",
            monitor_pid: null,
            pending_dispatch: {
              command: ["private-command"],
              stdin: prompt,
              branch: "feat/test",
              resumed: false,
              sent: {
                file: "sent.txt",
                excerpt: prompt,
                chars: prompt.length,
                start: 0,
                end: prompt.length,
              },
            },
          },
        ],
      });
      expect(
        (await readRun(project.root, "test")).agents[0]?.pending_dispatch
          ?.stdin,
      ).toBe(prompt);
      const before = await status({ run: "test", json: true }, project.root);
      for (const text of [
        "queue_id",
        "pending_dispatch",
        "private-command",
        prompt,
      ])
        expect(before).not.toContain(text);
      await updateAgent(
        project.root,
        "test",
        agent.name,
        outcome === "claimed"
          ? { monitor_pid: process.pid }
          : { status: "failed" },
      );
      const content = await readFile(
        join(project.root, ".fenrir/runs/test/run.json"),
        "utf8",
      );
      expect(content).not.toContain("pending_dispatch");
      expect(content).not.toContain(prompt);
      const record = (await readRun(project.root, "test")).agents[0];
      expect(record?.queue_id).toBe("queue-entry");
      expect(record).not.toHaveProperty("pending_dispatch");
    },
  );

  it.each([
    ["chosen-model", "high", "chosen-model (high)"],
    [null, "high", "vendor default (high)"],
    ["chosen-model", null, "chosen-model"],
    [null, null, "vendor default"],
  ])(
    "shows model %s and effort %s in JSON and the MODEL column",
    async (model, effort, cell) => {
      await writeRun(project.root, {
        id: "test",
        agents: [{ ...agent, model, effort }],
      });
      const result = JSON.parse(
        await status({ run: "test", json: true }, project.root),
      );
      expect(result.agents[0]).toMatchObject({ model, effort });
      const text = (await status({ run: "test" }, project.root)).split("\n");
      expect(text[1]?.split("\t")[3]).toBe("MODEL");
      expect(text[2]?.split("\t")[3]).toBe(cell);
    },
  );

  it("keeps configured effort when the vendor reports a different model", async () => {
    await writeRun(project.root, {
      id: "test",
      agents: [{ ...agent, model: "configured", effort: "low" }],
    });
    await appendEvent(project.root, "test", {
      source: "agent",
      type: "agent.model",
      agent: agent.name,
      attempt: 1,
      model: "reported",
    });
    expect(
      JSON.parse(await status({ run: "test", json: true }, project.root))
        .agents[0],
    ).toMatchObject({ model: "reported", effort: "low" });
    expect(
      (await status({ run: "test" }, project.root))
        .split("\n")[2]
        ?.split("\t")[3],
    ).toBe("reported (low)");
  });

  it("reads legacy run.json without model or effort and exposes null in status", async () => {
    const directory = join(project.root, ".fenrir/runs/legacy");
    await mkdir(directory, { recursive: true });
    await writeFile(
      join(directory, "run.json"),
      JSON.stringify({ id: "legacy", agents: [agent] }),
    );
    const record = (await readRun(project.root, "legacy")).agents[0];
    expect(record).not.toHaveProperty("model");
    expect(record).not.toHaveProperty("effort");
    const result = JSON.parse(
      await status({ run: "legacy", json: true }, project.root),
    );
    expect(result.agents[0]).toMatchObject({ model: null, effort: null });
    expect(
      (await status({ run: "legacy" }, project.root))
        .split("\n")[2]
        ?.split("\t")[3],
    ).toBe("vendor default");
  });
});

describe("status usage line", () => {
  it("prints input, output and cost", () => {
    expect(
      usageLine({
        input_tokens: 1500,
        output_tokens: 20,
        cost: { amount: 0.5, currency: "USD" },
      }),
    ).toEqual(["Usage: in 2k out 20, 0.50 USD"]);
  });

  it("prints nothing when no printable usage was reported", () => {
    expect(usageLine(null)).toEqual([]);
    expect(usageLine({ cached_input_tokens: 5, reasoning_tokens: 2 })).toEqual(
      [],
    );
  });
});
