import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { resolveRoleFile, shadowedPacket } from "../src/config/roles.js";

describe("role resolution", () => {
  it("resolves built-in packets from the repository skill", () => {
    const result = resolveRoleFile(process.cwd(), {
      packet: "worker",
      kind: "codex",
      launch_args: [],
    });
    expect(result.source).toBe("packet");
    expect(result.filePath.replace(/\\/g, "/")).toContain(
      "skills/fenrir/roles/worker.md",
    );
  });
  it("keeps project role files inside the project", async () => {
    const root = await mkdtemp(join(tmpdir(), "fenrir-roles-"));
    const result = resolveRoleFile(root, {
      instructions: "roles/worker.md",
      kind: "codex",
      launch_args: [],
    });
    expect(result.source).toBe("project");
    expect(result.filePath.replace(/\\/g, "/")).toContain(
      root.replace(/\\/g, "/"),
    );
  });
  it("detects shadowed built-in packet names", () => {
    expect(shadowedPacket(".fenrir/roles/worker.md")).toBe("worker");
    expect(shadowedPacket(".fenrir/roles/other.md")).toBeNull();
  });
});
