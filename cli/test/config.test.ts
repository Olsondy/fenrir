import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { stringify } from "yaml";
import {
  ConfigError,
  loadConfig,
  loadConfigWithMeta,
} from "../src/config/index.js";
import { configSchema } from "../src/config/schema.js";

function validConfig() {
  return {
    roles: {
      worker: { instructions: "roles/worker.md", kind: "codex" },
      planner: { instructions: "roles/planner.md", kind: "agy" },
      reviewer: { instructions: "roles/reviewer.md", kind: "claude" },
    },
    plan_partner: "planner",
    review: { role: "reviewer", max_cycles: 2 },
  };
}

describe("loadConfig", () => {
  let projectRoot: string;
  let configFile: string;

  beforeEach(async () => {
    projectRoot = await mkdtemp(join(tmpdir(), "fenrir-config-"));
    await mkdir(join(projectRoot, ".fenrir"));
    configFile = join(projectRoot, ".fenrir/config.yaml");
  });

  afterEach(async () => {
    await rm(projectRoot, { recursive: true, force: true });
  });

  async function writeConfig(config: unknown) {
    await writeFile(configFile, stringify(config));
  }

  it("accepts candidate models per vendor and checks every model name", async () => {
    await writeConfig({
      ...validConfig(),
      agents: { codex: { models: ["model-a", "model-b"] } },
    });
    expect((await loadConfig(projectRoot)).agents.codex).toEqual({
      command: "codex",
      models: ["model-a", "model-b"],
    });
    for (const bad of ["-m", "a\u0007b", " "]) {
      await writeConfig({
        ...validConfig(),
        agents: { agy: { models: [bad] } },
      });
      await expect(loadConfig(projectRoot)).rejects.toThrow(
        /agents\.agy\.models/,
      );
      const role = { ...validConfig().roles.worker, model: bad };
      await writeConfig({
        ...validConfig(),
        roles: { ...validConfig().roles, worker: role },
      });
      await expect(loadConfig(projectRoot)).rejects.toThrow(
        /roles\.worker\.model/,
      );
    }
  });

  it("loads a minimal config with safe defaults and no permission flags", async () => {
    await writeConfig(validConfig());
    const config = await loadConfig(projectRoot);
    expect(config.roles.worker?.launch_args).toEqual([]);
    expect(config.agents).toEqual({
      claude: { command: "claude", models: [] },
      codex: { command: "codex", models: [] },
      agy: { command: "agy", models: [] },
    });
    expect(config.verification).toEqual({});
    expect(config.skills.optional).toEqual([]);
  });

  it("preserves explicit launch args, command overrides and optional settings", async () => {
    const input = validConfig();
    await writeConfig({
      ...input,
      roles: {
        ...input.roles,
        worker: {
          ...input.roles.worker,
          launch_args: ["--sandbox", "workspace-write"],
        },
      },
      agents: { agy: { command: "gemini-wrapper" } },
      verification: { lint: "pnpm lint", full: ["pnpm test", "pnpm build"] },
      skills: {
        optional: [
          {
            name: "task-splitter",
            source: "skills/task-splitter",
            fallback: "Split tasks using built-in instructions.",
          },
        ],
      },
    });
    const config = await loadConfig(projectRoot);
    expect(config.roles.worker?.launch_args).toEqual([
      "--sandbox",
      "workspace-write",
    ]);
    expect(config.agents.agy.command).toBe("gemini-wrapper");
    expect(config.agents.codex.command).toBe("codex");
    expect(config.verification.full).toEqual(["pnpm test", "pnpm build"]);
    expect(config.skills.optional[0]?.name).toBe("task-splitter");
  });

  it("reports a missing file with its path and creation instructions", async () => {
    await expect(loadConfig(projectRoot)).rejects.toBeInstanceOf(ConfigError);
    await expect(loadConfig(projectRoot)).rejects.toThrow(
      `${configFile}: Config file is missing. Run fenrir setup`,
    );
  });

  it("resolves new and legacy configuration metadata and rejects both", async () => {
    await writeConfig(validConfig());
    expect((await loadConfigWithMeta(projectRoot)).legacy).toBe(false);
    await rm(configFile);
    await mkdir(join(projectRoot, ".agents"));
    const legacy = join(projectRoot, ".agents/fenrir.yaml");
    await writeFile(legacy, stringify(validConfig()));
    expect((await loadConfigWithMeta(projectRoot)).legacy).toBe(true);
    await writeFile(configFile, stringify(validConfig()));
    await expect(loadConfig(projectRoot)).rejects.toThrow(
      "Both .fenrir/config.yaml and .agents/fenrir.yaml exist",
    );
  });

  it("validates built-in packets and the role either/or rule", () => {
    const base = {
      plan_partner: "worker",
      review: { role: "worker", max_cycles: 1 },
    };
    expect(
      configSchema.safeParse({
        ...base,
        roles: { worker: { packet: "worker", kind: "codex" } },
      }).success,
    ).toBe(true);
    const unknown = configSchema.safeParse({
      ...base,
      roles: { worker: { packet: "workr", kind: "codex" } },
    });
    expect(unknown.success).toBe(false);
    if (!unknown.success)
      expect(unknown.error.message).toContain("plan-partner");
    for (const role of [
      { packet: "worker", instructions: "x", kind: "codex" },
      { kind: "codex" },
    ]) {
      const result = configSchema.safeParse({
        ...base,
        roles: { worker: role },
      });
      expect(result.success).toBe(false);
      if (!result.success)
        expect(result.error.message).toContain("Set either packet");
    }
  });

  it.each([
    [
      "unknown kind",
      { roles: { worker: { instructions: "worker.md", kind: "other" } } },
      "roles.worker.kind",
    ],
    [
      "invalid launch args",
      {
        roles: {
          worker: {
            instructions: "worker.md",
            kind: "codex",
            launch_args: "--sandbox",
          },
        },
      },
      "roles.worker.launch_args",
    ],
    [
      "missing instructions",
      { roles: { worker: { kind: "codex" } } },
      "Set either packet (plan-partner, worker or reviewer) or instructions (a project file), not both.",
    ],
    ["empty roles", { roles: {} }, "roles"],
    ["unknown plan partner", { plan_partner: "missing" }, "plan_partner"],
    [
      "unknown reviewer",
      { review: { role: "missing", max_cycles: 2 } },
      "review.role",
    ],
    [
      "too many cycles",
      { review: { role: "reviewer", max_cycles: 3 } },
      "review.max_cycles",
    ],
    [
      "zero cycles",
      { review: { role: "reviewer", max_cycles: 0 } },
      "review.max_cycles",
    ],
    [
      "removed runs section",
      { runs: { track: false } },
      "runs section was removed",
    ],
    [
      "blank command",
      { agents: { agy: { command: " " } } },
      "agents.agy.command",
    ],
    [
      "invalid verification",
      { verification: { lint: 42 } },
      "verification.lint",
    ],
    [
      "missing fallback",
      { skills: { optional: [{ name: "helper", source: "skills/helper" }] } },
      "skills.optional.0.fallback",
    ],
    [
      "misspelled setting",
      { review: { role: "reviewer", max_cycles: 1, cycles: 2 } },
      "cycles",
    ],
    ["inherited role reference", { plan_partner: "toString" }, "plan_partner"],
    [
      "option-like model",
      {
        roles: { worker: { instructions: "w.md", kind: "codex", model: "-x" } },
      },
      "roles.worker.model",
    ],
    ...[
      ["-m=other"],
      ["-mother"],
      ["--config", "model=other"],
      ["--config=model=other"],
      ["-c=model=other"],
      ["-cmodel=other"],
    ].map((args): [string, Record<string, unknown>, string] => [
      `model also in codex launch args ${args.join(" ")}`,
      {
        roles: {
          worker: {
            instructions: "w.md",
            kind: "codex",
            model: "m",
            launch_args: args,
          },
        },
      },
      "Keep it in model",
    ]),
    [
      "model also in codex launch args -m other",
      {
        roles: {
          worker: {
            instructions: "w.md",
            kind: "codex",
            model: "m",
            launch_args: ["-m", "other"],
          },
        },
      },
      "Keep it in model",
    ],
    [
      "model also in codex launch args -c model=other",
      {
        roles: {
          worker: {
            instructions: "w.md",
            kind: "codex",
            model: "m",
            launch_args: ["-c", "model=other"],
          },
        },
      },
      "Keep it in model",
    ],
    [
      "model also in claude launch args --model other",
      {
        roles: {
          worker: {
            instructions: "w.md",
            kind: "claude",
            model: "m",
            launch_args: ["--model", "other"],
          },
        },
      },
      "Keep it in model",
    ],
    [
      "model also in agy launch args --model=other",
      {
        roles: {
          worker: {
            instructions: "w.md",
            kind: "agy",
            model: "m",
            launch_args: ["--model=other"],
          },
        },
      },
      "Keep it in model",
    ],
  ])(
    "rejects %s with an actionable field path",
    async (_name, override, field) => {
      await writeConfig({ ...validConfig(), ...override });
      await expect(loadConfig(projectRoot)).rejects.toThrow(field);
      await expect(loadConfig(projectRoot)).rejects.toThrow(
        "Fix the fields above",
      );
    },
  );

  it("keeps an optional role model and leaves other roles on the vendor default", async () => {
    const input = validConfig();
    await writeConfig({
      ...input,
      roles: {
        ...input.roles,
        worker: {
          ...input.roles.worker,
          model: " gpt-example ",
          // Other model settings are not the model.
          launch_args: [
            "-c",
            "model_reasoning_effort=high",
            "--sandbox",
            "read-only",
          ],
        },
      },
    });
    const config = await loadConfig(projectRoot);
    expect(config.roles.worker?.model).toBe("gpt-example");
    expect(config.roles.planner?.model).toBeUndefined();
  });

  it.each([
    ["--dangerously-skip-permissions"],
    ["--allow-dangerously-skip-permissions"],
    ["--permission-mode", "bypassPermissions"],
    ["--permission-mode=bypassPermissions"],
  ])("refuses a managed host that bypasses permissions (%s)", (...args) => {
    const host = { kind: "claude", launch_args: args };
    const result = configSchema.safeParse({ ...validConfig(), host });
    expect(result.error?.issues[0]?.path).toEqual(["host", "launch_args"]);
  });

  it("leaves the host to the user's conversation unless configured", () => {
    expect(configSchema.parse(validConfig()).host).toBeUndefined();
    const host = { kind: "claude", launch_args: ["--permission-mode", "plan"] };
    expect(configSchema.parse({ ...validConfig(), host }).host?.max_turns).toBe(
      30,
    );
    expect(
      configSchema.safeParse({
        ...validConfig(),
        host: { ...host, kind: "codex" },
      }).success,
    ).toBe(false);
  });

  it("defaults to one open host and accepts two", () => {
    const host = { kind: "claude", launch_args: [] };
    expect(configSchema.parse({ ...validConfig(), host }).host?.max_open).toBe(
      1,
    );
    expect(
      configSchema.parse({ ...validConfig(), host: { ...host, max_open: 2 } })
        .host?.max_open,
    ).toBe(2);
  });

  it.each([0, 1.5, 11])(
    "rejects host.max_open %s at its field path",
    (max_open) => {
      const result = configSchema.safeParse({
        ...validConfig(),
        host: { kind: "claude", launch_args: [], max_open },
      });
      expect(result.error?.issues[0]?.path).toEqual(["host", "max_open"]);
    },
  );

  it.each(["", "null", "[]"])(
    "rejects an empty or non-object document (%j)",
    async (source) => {
      await writeFile(configFile, source);
      await expect(loadConfig(projectRoot)).rejects.toThrow("<root>");
    },
  );

  it.each(["roles: [", "roles: {}\nroles: {}"])(
    "reports malformed YAML and duplicate keys (%j)",
    async (source) => {
      await writeFile(configFile, source);
      await expect(loadConfig(projectRoot)).rejects.toThrow("Invalid YAML");
      await expect(loadConfig(projectRoot)).rejects.toThrow("line");
      await expect(loadConfig(projectRoot)).rejects.toThrow(
        "Fix the YAML syntax",
      );
    },
  );
});
