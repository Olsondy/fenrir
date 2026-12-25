import { appendFile, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { hostResume } from "../src/commands/host.js";
import { eventsFile, readEvents } from "../src/events/log.js";
import { hostUsage } from "../src/events/usage.js";
import { readHost } from "../src/host/state.js";
import { setupHostProject } from "./helpers/host-project.js";

describe("the host session after sign-off", () => {
  const project = setupHostProject();

  it("briefs a new session with the plan and answer, then resumes it and adds both sessions' costs", async () => {
    await project.start("fresh", "lite");
    await project.signOff();
    expect((await project.wait()).state).toBe("waiting-user");
    const prompts = await project.prompts();
    expect(prompts.map((entry) => entry.resumed)).toEqual([false, true, false]);
    expect(prompts[2]?.prompt).toContain(".fenrir/runs/garden/plan.md");
    expect(prompts[2]?.prompt).toContain("fenrir status --run garden");
    expect(prompts[2]?.prompt).toContain("<answer>\nYes, merge it.\n</answer>");
    expect(prompts[2]?.prompt).toContain("<fenrir-skill>");
    const session = (await readHost(project.root, "garden"))?.session_id;
    expect(session).toBe("host-session-3");
    vi.stubEnv("FENRIR_FAKE_HOST", "repeat");
    await project.answer();
    await project.wait();
    const last = (await project.prompts()).at(-1);
    expect(last?.resumed).toBe(true);
    expect(last?.args).toContain(session);
    const events = await readEvents(project.root, "garden");
    expect(
      events.filter(
        (event) => event.type === "host.turn_started" && event.fresh,
      ),
    ).toMatchObject([{ turn: 3, fresh: true }]);
    expect(hostUsage(events)?.cost?.amount).toBeCloseTo(0.2);
  });

  it.each(["no-level", "no-plan", "empty-plan"])(
    "keeps the session with %s",
    async (mode) => {
      await project.start("work", mode === "no-level" ? undefined : "lite");
      expect((await project.wait()).state).toBe("waiting-user");
      if (mode !== "no-plan")
        await writeFile(
          join(project.root, ".fenrir/runs/garden/plan.md"),
          mode === "empty-plan" ? " \n" : "Plan.",
        );
      await project.answer("signoff");
      await project.wait();
      expect((await project.prompts())[2]?.resumed).toBe(true);
      expect(
        (await readEvents(project.root, "garden")).some(
          (event) => event.type === "host.turn_started" && event.fresh,
        ),
      ).toBe(false);
    },
  );

  it("resumes a legacy light run and retries the brief with its level and answer", async () => {
    await project.start("fresh-fail");
    expect((await project.wait()).state).toBe("waiting-user");
    await appendFile(
      eventsFile(project.root, "garden"),
      `${JSON.stringify({
        type: "phase.marked",
        source: "host",
        run: "garden",
        at: new Date().toISOString(),
        phase: "signoff",
        level: "light",
      })}\n`,
    );
    await project.answer("signoff");
    expect((await project.wait()).reason).toBe("turn-failed");
    expect(await readHost(project.root, "garden")).toMatchObject({
      fresh: true,
      session_id: null,
      answers: [{ task: "signoff" }],
    });
    await hostResume({ run: "garden" }, project.root);
    expect((await project.wait()).state).toBe("waiting-user");
    const prompts = await project.prompts();
    expect(prompts.slice(2).map((entry) => entry.resumed)).toEqual([
      false,
      false,
    ]);
    expect(prompts[3]?.prompt).toContain("- Level: lite");
    expect(prompts[3]?.prompt).toBe(prompts[2]?.prompt);
    expect((await readHost(project.root, "garden"))?.answers).toEqual([]);
    expect(
      hostUsage(await readEvents(project.root, "garden"))?.cost?.amount,
    ).toBeCloseTo(0.2);
  });

  it("starts another new session when the user answers the revised sign-off", async () => {
    await project.start("fresh-change", "lite");
    await project.signOff();
    expect((await project.wait()).questions[0]?.text).toBe("Revised plan?");
    await project.answer("signoff");
    expect((await project.wait()).state).toBe("waiting-user");
    expect((await project.prompts()).map((entry) => entry.resumed)).toEqual([
      false,
      true,
      false,
      false,
    ]);
  });

  it("reads an old host.json with an empty queue and no new-session state", async () => {
    await project.start("repeat");
    await project.wait();
    const file = join(project.root, ".fenrir/runs/garden/host.json");
    const host = JSON.parse(await readFile(file, "utf8"));
    for (const field of [
      "queue",
      "chain",
      "chain_results",
      "queue_break",
      "turn_news",
      "fresh",
    ])
      delete host[field];
    await writeFile(file, JSON.stringify(host));
    expect(await readHost(project.root, "garden")).toMatchObject({
      queue: [],
      chain: null,
      fresh: false,
    });
  });
});
