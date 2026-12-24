import { describe, expect, it } from "vitest";
import {
  menuGroups,
  parseModelInput,
  pickShown,
  readWriteToken,
  rowsForNewFile,
  saveConfig,
} from "../board-ui/lib/role-models.js";
import { usedModels } from "../src/board/config.js";
import type { BoardRoleConfig, BoardRoleEntry } from "../src/board/types.js";
import { eventSchema } from "../src/events/schema.js";

const entry = (over: Partial<BoardRoleEntry> = {}): BoardRoleEntry => ({
  name: "planner",
  kind: "agy",
  model: null,
  effort: null,
  efforts: [],
  effort_locked_by_launch_args: false,
  candidates: [],
  listed: [],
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
  host: null,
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

  it("drops errors and conflicts when a newer file arrives, but keeps saves in flight", () => {
    expect(
      rowsForNewFile({
        planner: { phase: "error" },
        worker: { phase: "saving" },
        reviewer: { phase: "conflict" },
        other: { phase: "saved" },
      }),
    ).toEqual({ worker: { phase: "saving" } });
  });

  it("lists the models runs used, newest attempt first", () => {
    const lane = (model: string | null, at: string, kind = "agy" as const) => ({
      kind,
      model,
      started_at: at,
      dispatched_at: at,
    });
    const used = usedModels([
      lane("old", "2026-12-01T00:00:00Z"),
      lane("new", "2026-12-09T00:00:00Z"),
      lane(null, "2026-12-10T00:00:00Z"),
      lane("old", "2026-12-02T00:00:00Z"),
      lane("cx", "2026-12-05T00:00:00Z", "codex" as never),
    ]);
    expect(used.get("agy")).toEqual(["new", "old"]);
    expect(used.get("codex")).toEqual(["cx"]);
  });

  it("merges host turn models under claude, newest first without repeats", () => {
    const events = [
      { type: "host.turn_started", turn: 1, model: "host-old" },
      {
        type: "host.turn_ended",
        turn: 1,
        status: "succeeded",
        model: "shared",
      },
      { type: "host.turn_started", turn: 2, model: "host-new" },
      {
        type: "host.turn_ended",
        turn: 2,
        status: "succeeded",
        model: "shared",
      },
      { type: "host.turn_started", turn: 3 },
      { type: "host.turn_ended", turn: 3, status: "succeeded" },
    ].map((event, index) =>
      eventSchema.parse({
        ...event,
        source: "cli",
        run: "example",
        at: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
      }),
    );
    const lanes = [
      {
        kind: "claude" as const,
        model: "shared",
        started_at: null,
        dispatched_at: "2026-01-01T00:00:00.000Z",
      },
    ];
    const original = structuredClone({ lanes, events });
    expect(usedModels(lanes, events).get("claude")).toEqual([
      "shared",
      "host-new",
      "host-old",
    ]);
    expect({ lanes, events }).toEqual(original);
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
    const ok = await saveConfig(
      { role: "plan partner" },
      { model: "model-b" },
      "a".repeat(64),
      "f00d",
      reply(200, { roles_config: config }) as typeof fetch,
    );
    expect(ok).toEqual({ ok: true, config });
    expect(calls[0]?.url).toBe("/api/config/roles/plan%20partner");
    expect(calls[0]?.init.method).toBe("PATCH");
    expect(calls[0]?.init.headers).toMatchObject({ "X-Fenrir-Token": "f00d" });
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      model: "model-b",
      revision: "a".repeat(64),
    });

    const conflict = await saveConfig(
      { role: "planner" },
      { model: null },
      "a".repeat(64),
      "f00d",
      reply(409, {
        code: "configConflict",
        error: "changed",
        roles_config: config,
      }) as typeof fetch,
    );
    expect(conflict).toMatchObject({ ok: false, status: 409, config });

    const offline = await saveConfig(
      { role: "planner" },
      { model: null },
      "a",
      "f00d",
      (async () => {
        throw new TypeError("network");
      }) as typeof fetch,
    );
    expect(offline).toMatchObject({ ok: false, status: 0, code: "offline" });
  });

  it.each([
    ["host", "/api/config/host"],
    [{ role: "host" }, "/api/config/roles/host"],
    [{ role: "plan/partner" }, "/api/config/roles/plan%2Fpartner"],
  ] as const)(
    "saves both fields and effort alone for %j",
    async (target, path) => {
      for (const change of [
        { model: "model-b", effort: "high" },
        { model: null, effort: null },
        { effort: "low" },
      ]) {
        const send = (async (url, init) => {
          expect(url).toBe(path);
          expect(init?.method).toBe("PATCH");
          expect(init?.headers).toEqual({
            "Content-Type": "application/json",
            "X-Fenrir-Token": "f00d",
          });
          expect(JSON.parse(String(init?.body))).toEqual({
            ...change,
            revision: "rev",
          });
          return new Response(JSON.stringify({ roles_config: config }));
        }) as typeof fetch;
        expect(await saveConfig(target, change, "rev", "f00d", send)).toEqual({
          ok: true,
          config,
        });
      }
    },
  );
});
