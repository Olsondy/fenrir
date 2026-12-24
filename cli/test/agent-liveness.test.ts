import { describe, expect, it } from "vitest";
import { AgentLiveness, processExists } from "../src/run/process.js";
import { within } from "./helpers/timing.js";

const deadPid = 2_147_483_647;
const agent = {
  name: "worker",
  status: "running" as const,
  pid: null,
  started_at: new Date(0).toISOString(),
};

describe("shared agent liveness", () => {
  it("counts a live agent or its live monitor", () => {
    expect(processExists(deadPid)).toBe(false);
    const liveness = new AgentLiveness();
    expect(
      liveness.isRunning({ ...agent, pid: process.pid, monitor_pid: deadPid }),
    ).toBe(true);
    expect(
      liveness.isRunning({ ...agent, pid: deadPid, monitor_pid: process.pid }),
    ).toBe(true);
    expect(
      liveness.isRunning({ ...agent, pid: deadPid, monitor_pid: deadPid }),
    ).toBe(false);
  });

  it("ignores completed records even when their pid is still alive", () => {
    const liveness = new AgentLiveness();
    for (const status of ["failed", "succeeded"] as const)
      expect(liveness.isRunning({ ...agent, status, pid: process.pid })).toBe(
        false,
      );
  });

  it("preserves startup and legacy completion grace without renewing them", () => {
    const liveness = new AgentLiveness();
    expect(liveness.isRunning(agent, within(0.2), 0)).toBe(true);
    expect(liveness.isRunning(agent, within(0.5), 0)).toBe(true);
    expect(liveness.isRunning(agent, within(0.5), within(0.01))).toBe(true);
    expect(liveness.isRunning(agent, within(0.5), within(0.05))).toBe(false);
    expect(liveness.isRunning(agent, within(0.5), within(0.1))).toBe(false);
  });

  it("gives legacy records time to finish after a vendor disappears, and resets when it returns", () => {
    const liveness = new AgentLiveness();
    const legacy = { ...agent, pid: deadPid };
    expect(liveness.isRunning(legacy, within(0.5), 0)).toBe(true);
    expect(liveness.isRunning(legacy, within(0.5), within(0.05))).toBe(false);
    expect(
      liveness.isRunning(
        { ...legacy, pid: process.pid },
        within(0.5),
        within(0.1),
      ),
    ).toBe(true);
    expect(liveness.isRunning(legacy, within(0.5), within(0.15))).toBe(true);
    expect(liveness.isRunning(legacy, within(0.5), within(0.2))).toBe(false);
  });
});
