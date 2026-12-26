import { describe, expect, it } from "vitest";
import {
  homeChange,
  homeChoice,
  levelChange,
  levelChoice,
  levelInModel,
  menuGroups,
  modelAndEffort,
  modelChange,
  parseModelInput,
  pickShown,
  readWriteToken,
  revisionChain,
  rowsForNewFile,
  saveConfig,
} from "../board-ui/lib/role-models.js";
import { usedModels } from "../src/board/config.js";
import type { BoardRoleConfig, BoardRoleEntry } from "../src/board/types.js";
import { EFFORT_LEVELS, effortInModel } from "../src/config/schema.js";
import { eventSchema } from "../src/events/schema.js";

const entry = (over: Partial<BoardRoleEntry> = {}): BoardRoleEntry => ({
  name: "planner",
  kind: "agy",
  home: null,
  homes: [],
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
  settings: null,
  error: null,
};
const doc = (content: string | null) => ({
  querySelector: () =>
    content === null ? null : { getAttribute: () => content },
});

describe("role models", () => {
  it("offers local homes in order and keeps a missing configured home visible", () => {
    expect(homeChoice(entry())).toBeNull();
    expect(homeChoice(entry({ home: "missing" }))).toEqual({
      current: "missing",
      options: [null, "missing"],
      missing: true,
    });
    const role = entry({
      kind: "codex",
      home: "second",
      homes: ["first", "second"],
    });
    expect(homeChoice(role)).toEqual({
      current: "second",
      options: [null, "first", "second"],
      missing: false,
    });
    expect(homeChoice({ ...role, home: "missing" })?.options).toEqual([
      null,
      "first",
      "second",
      "missing",
    ]);
    expect(homeChange(role, "second")).toBeNull();
    expect(homeChange(role, "first")).toEqual({ home: "first" });
    expect(homeChange(role, null)).toEqual({ home: null });
  });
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

  it("groups configured, listed and used models in order without duplicates", () => {
    expect(
      menuGroups(
        entry({
          candidates: ["b", "a", "b"],
          listed: ["a", "d", "c", "d"],
          used: ["b", "c", "f", "e", "f"],
        }),
      ),
    ).toEqual({ configured: ["b", "a"], listed: ["d", "c"], used: ["f", "e"] });
    expect(menuGroups(entry())).toEqual({
      configured: [],
      listed: [],
      used: [],
    });
  });

  it("offers the CLI default before known efforts and selects the configured effort", () => {
    for (const kind of ["claude", "codex", "agy"] as const) {
      for (const effort of [null, "high"]) {
        expect(
          levelChoice(
            entry({ kind, model: "model-x", efforts: ["low", "high"], effort }),
          ),
        ).toEqual({
          current: effort,
          options: [null, "low", "high"],
          in_model: false,
          locked: false,
        });
      }
    }
    expect(levelChoice(entry()).options).toEqual([null]);
  });

  it("appends an unknown configured effort only once", () => {
    expect(
      levelChoice(entry({ effort: "ultra", efforts: ["low", "high"] })),
    ).toEqual({
      current: "ultra",
      options: [null, "low", "high", "ultra"],
      in_model: false,
      locked: false,
    });
    expect(
      levelChoice(entry({ effort: "high", efforts: ["low", "high"] })).options,
    ).toEqual([null, "low", "high"]);
  });

  it("offers known sibling levels in effort order and always keeps the current model", () => {
    const role = entry({
      model: "gemini-x-high",
      effort: "ultra",
      efforts: ["none", "low", "medium", "high", "xhigh", "max"],
      candidates: ["gemini-x-max", "gemini-x-low", "gemini-x-low"],
      listed: ["gemini-x-xhigh", "other-none"],
      used: ["gemini-x-medium", "gemini-x-ultra"],
    });
    const original = structuredClone(role);
    expect(levelChoice(role)).toEqual({
      current: "high",
      options: ["low", "medium", "high", "xhigh", "max"],
      in_model: true,
      locked: false,
    });
    expect(role).toEqual(original);
    expect(
      levelChoice(entry({ model: "gemini-x-high", efforts: ["low", "high"] }))
        .options,
    ).toEqual(["high"]);
  });

  it("locks efforts from launch args and embedded levels from locked models", () => {
    for (const embedded of [false, true]) {
      for (const effortLocked of [false, true]) {
        for (const modelLocked of [false, true]) {
          const role = entry({
            model: embedded ? "gemini-x-high" : "gemini-x",
            efforts: ["low", "high"],
            effort_locked_by_launch_args: effortLocked,
            locked_by_launch_args: modelLocked,
          });
          const locked = effortLocked || (embedded && modelLocked);
          expect(levelChoice(role).locked).toBe(locked);
          expect(levelChange(role, "low")).toEqual(
            locked
              ? null
              : embedded
                ? { model: "gemini-x-low" }
                : { effort: "low" },
          );
        }
      }
    }
  });

  it("clears a separate effort only when the chosen model embeds a level", () => {
    const role = entry({
      model: "gemini-x",
      effort: "low",
      efforts: ["low", "high"],
    });
    expect(modelChange(role, "gemini-x-high")).toEqual({
      model: "gemini-x-high",
      effort: null,
    });
    expect(modelChange({ ...role, effort: null }, "gemini-x-high")).toEqual({
      model: "gemini-x-high",
    });
    expect(modelChange(role, "other")).toEqual({ model: "other" });
    expect(modelChange(role, null)).toEqual({ model: null });
    expect(modelChange({ ...role, kind: "codex" }, "gemini-x-high")).toEqual({
      model: "gemini-x-high",
    });
  });

  it("preserves a launch-arg effort when choosing a model with an embedded level", () => {
    const role = entry({
      effort: "low",
      efforts: ["low", "high"],
      effort_locked_by_launch_args: true,
    });
    expect(modelChange(role, "gemini-x-high")).toEqual({
      model: "gemini-x-high",
    });
    expect(
      modelChange(
        { ...role, effort_locked_by_launch_args: false },
        "gemini-x-high",
      ),
    ).toEqual({ model: "gemini-x-high", effort: null });
  });

  it("changes separate effort or the embedded model and ignores the current level", () => {
    const role = entry({
      model: "gemini-x",
      effort: "high",
      efforts: ["low", "high"],
    });
    expect(levelChange(role, "low")).toEqual({ effort: "low" });
    expect(levelChange(role, null)).toEqual({ effort: null });
    expect(levelChange(role, "high")).toBeNull();
    expect(levelChange(entry(), null)).toBeNull();
    const embedded = { ...role, model: "gemini-x-high", effort: null };
    expect(levelChange(embedded, "low")).toEqual({ model: "gemini-x-low" });
    expect(levelChange(embedded, "high")).toBeNull();
    expect(levelChange(embedded, null)).toBeNull();
  });

  it("ignores the current model and models locked by launch args", () => {
    const role = entry({ model: "model-x" });
    expect(modelChange(role, "model-x")).toBeNull();
    expect(modelChange(entry(), null)).toBeNull();
    for (const model of [null, "other-high"]) {
      expect(
        modelChange({ ...role, locked_by_launch_args: true }, model),
      ).toBeNull();
    }
    expect(
      modelChange({ ...role, effort_locked_by_launch_args: true }, "other"),
    ).toEqual({ model: "other" });
  });

  it("matches schema effort detection for the same kinds and model names", () => {
    const names = [
      null,
      "",
      "gemini-x",
      "gemini-x-ultra",
      "gemini-x-HIGH",
      "gemini-x-high-extra",
      "high",
      "-high",
      "gemini-x-",
      "gemini-x--high",
      ...EFFORT_LEVELS.agy.map((level) => `gemini-x-${level}`),
    ];
    for (const kind of ["claude", "codex", "agy"] as const) {
      for (const model of names) {
        const fromSchema = effortInModel(kind, model ?? undefined);
        expect(
          levelInModel({ kind, efforts: [...EFFORT_LEVELS[kind]] }, model),
          `${kind}: ${model}`,
        ).toEqual(
          fromSchema && { family: fromSchema.family, level: fromSchema.effort },
        );
      }
    }
  });

  it("requires a family before a known suffix and uses the entry's efforts", () => {
    const role = entry({ efforts: ["high", "ultra"] });
    expect(levelInModel(role, "gemini-x-ultra")).toEqual({
      family: "gemini-x",
      level: "ultra",
    });
    expect(levelInModel(role, "gemini-x-low")).toBeNull();
    for (const model of ["high", "-high", "ultra", "-ultra"])
      expect(levelInModel(role, model)).toBeNull();
  });

  it.each([
    ["model-x", "high", "model-x · high"],
    ["model-x", null, "model-x"],
    [null, "high", "high"],
    [null, null, null],
  ])("combines model %j and effort %j as %j", (model, effort, label) => {
    expect(modelAndEffort(model, effort)).toBe(label);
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

  it("follows own saves from revision to revision, but not a change made elsewhere", () => {
    const chain = revisionChain();
    expect(chain.current("a")).toBe("a");
    chain.now("b", "a");
    chain.now("c", "b");
    expect(chain.current("a")).toBe("c");
    expect(chain.current("by-hand")).toBe("by-hand");
    // Back to the first content, by an own save or by hand.
    chain.now("a", "c");
    expect([chain.current("a"), chain.current("b")]).toEqual(["a", "a"]);
    chain.now("b", "a");
    chain.now("a");
    expect(chain.current("a")).toBe("a");
    chain.now("a", "a");
    expect(chain.current("a")).toBe("a");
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
