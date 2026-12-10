import { describe, expect, it } from "vitest";
import {
  menuGroups,
  parseModelInput,
  pickShown,
  readWriteToken,
  saveRoleModel,
} from "../board-ui/lib/role-models.js";
import type { BoardRoleConfig, BoardRoleEntry } from "../src/board/types.js";

const entry = (over: Partial<BoardRoleEntry> = {}): BoardRoleEntry => ({
  name: "planner",
  kind: "agy",
  model: null,
  candidates: [],
  used: [],
  locked_by_launch_args: false,
  ...over,
});
const config: BoardRoleConfig = {
  status: "ok",
  path: ".fenrir/config.yaml",
  legacy: false,
  revision: "b".repeat(64),
  roles: [entry({ model: "model-b" })],
  error: null,
};
const doc = (content: string | null) => ({
  querySelector: () =>
    content === null ? null : { getAttribute: () => content },
});

describe("role models", () => {
  it("reads the write token only when the page carries a hex one", () => {
    expect(readWriteToken(doc("abc123") as never)).toBe("abc123");
    expect(readWriteToken(doc(null) as never)).toBeNull();
    expect(readWriteToken(doc("<x>") as never)).toBeNull();
  });

  it("treats a blank model as the vendor default and rejects flags and control characters", () => {
    expect(parseModelInput("  ")).toEqual({ ok: true, model: null });
    expect(parseModelInput(" model-a ")).toEqual({
      ok: true,
      model: "model-a",
    });
    expect(parseModelInput("-m x")).toEqual({ ok: false, error: "dash" });
    expect(parseModelInput("a\nb")).toEqual({ ok: false, error: "control" });
  });

  it("groups configured candidates first and drops used ones already configured", () => {
    expect(
      menuGroups(entry({ candidates: ["a", "b", "a"], used: ["b", "c", "c"] })),
    ).toEqual({ configured: ["a", "b"], used: ["c"] });
  });

  it("shows a saved copy only until the overview carries the same file", () => {
    const saved = { ...config, revision: "c".repeat(64) };
    expect(pickShown(config, null)).toBe(config);
    expect(pickShown(config, saved)).toBe(saved);
    // The overview caught up (perhaps before the response): it wins, with newer run data.
    const caughtUp = { ...saved, roles: [entry({ used: ["model-new"] })] };
    expect(pickShown(caughtUp, saved)).toBe(caughtUp);
  });

  it("sends one PATCH with the token and revision, and reports conflicts with the fresh file", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const reply =
      (status: number, body: unknown) =>
      async (url: string | URL | Request, init?: RequestInit) => {
        calls.push({ url: String(url), init: init ?? {} });
        return new Response(JSON.stringify(body), { status });
      };
    const ok = await saveRoleModel(
      "plan partner",
      "model-b",
      "a".repeat(64),
      "f00d",
      reply(200, { roles_config: config }) as typeof fetch,
    );
    expect(ok).toEqual({ ok: true, config });
    expect(calls[0]?.url).toBe("/api/config/roles/plan%20partner/model");
    expect(calls[0]?.init.method).toBe("PATCH");
    expect(calls[0]?.init.headers).toMatchObject({ "X-Fenrir-Token": "f00d" });
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      model: "model-b",
      revision: "a".repeat(64),
    });

    const conflict = await saveRoleModel(
      "planner",
      null,
      "a".repeat(64),
      "f00d",
      reply(409, {
        code: "configConflict",
        error: "changed",
        roles_config: config,
      }) as typeof fetch,
    );
    expect(conflict).toMatchObject({ ok: false, status: 409, config });

    const offline = await saveRoleModel(
      "planner",
      null,
      "a",
      "f00d",
      (async () => {
        throw new TypeError("network");
      }) as typeof fetch,
    );
    expect(offline).toMatchObject({ ok: false, status: 0, code: "offline" });
  });
});
