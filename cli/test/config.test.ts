import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { stringify } from "yaml";
import {
  type AgentKind,
  ConfigError,
  configuredEffort,
  configuredModel,
  EFFORT_LEVELS,
  effortInArgs,
  effortInModel,
  effortSchema,
  loadConfig,
  loadConfigWithMeta,
  modelInArgs,
  setsEffort,
  setsModel,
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

const kinds: AgentKind[] = ["claude", "codex", "agy"];
describe("board configuration", () => {
  it("defaults auto_start with a missing or empty board section", () => {
    expect(configSchema.parse(validConfig()).board).toEqual({
      auto_start: true,
    });
    expect(configSchema.parse({ ...validConfig(), board: {} }).board).toEqual({
      auto_start: true,
    });
    expect(
      configSchema.parse({ ...validConfig(), board: { auto_start: false } })
        .board.auto_start,
    ).toBe(false);
  });
  it.each([{ auto_start: "false" }, { unknown: true }])(
    "rejects invalid board settings %j",
    (board) => {
      expect(configSchema.safeParse({ ...validConfig(), board }).success).toBe(
        false,
      );
    },
  );
});
const codexOverrides = [
  (value: string) => ["-c", value],
  (value: string) => ["--config", value],
  (value: string) => [`-c${value}`],
  (value: string) => [`-c=${value}`],
  (value: string) => [`--config=${value}`],
];
const effortArgs = [["--effort", "high"], ["--effort=high"]];
const emptyEffortArgs = [["--effort"], ["--effort", ""], ["--effort="]];
const emptyCodexEffortArgs = codexOverrides.flatMap((args) =>
  ["", '""', "''"].map((value) => args(`model_reasoning_effort = ${value}`)),
);
const codexEffortArgs = codexOverrides.flatMap((args) =>
  ["high", '"high"', "'high'"].map((value) =>
    args(`model_reasoning_effort = ${value}`),
  ),
);

describe("effort configuration", () => {
  it.each(kinds)(
    "resolves configured %s effort and model for recording",
    (kind) => {
      const launch_args: readonly string[] = [
        "--model=from-args",
        "--effort=high",
      ];
      expect(configuredEffort(kind, { effort: "low", launch_args })).toBe(
        "low",
      );
      expect(configuredEffort(kind, { launch_args })).toBe("high");
      expect(configuredEffort(kind, { launch_args: [] })).toBeUndefined();
      expect(configuredModel(kind, { model: "configured", launch_args })).toBe(
        "configured",
      );
      expect(configuredModel(kind, { launch_args })).toBe("from-args");
      expect(configuredModel(kind, { launch_args: [] })).toBeUndefined();
    },
  );

  it.each(codexOverrides)(
    "records effort and model from Codex config overrides (%s)",
    (args) => {
      const launch_args = [
        ...args('model_reasoning_effort="high"'),
        ...args('model="from-args"'),
      ];
      expect(configuredEffort("codex", { launch_args })).toBe("high");
      expect(configuredModel("codex", { launch_args })).toBe("from-args");
    },
  );

  it("does not infer recorded effort from an agy model suffix", () => {
    expect(
      configuredEffort("agy", { launch_args: ["--model=gemini-x-high"] }),
    ).toBeUndefined();
  });

  function withRole(role: Record<string, unknown>) {
    const input = validConfig();
    return {
      ...input,
      roles: { ...input.roles, worker: { ...input.roles.worker, ...role } },
    };
  }

  it("preserves the exact parsed config when effort is absent", () => {
    const input = validConfig();
    const result = configSchema.parse({
      ...input,
      host: { kind: "claude", launch_args: [] },
    });
    expect(result).toStrictEqual({
      ...input,
      roles: Object.fromEntries(
        Object.entries(input.roles).map(([name, role]) => [
          name,
          { ...role, launch_args: [] },
        ]),
      ),
      host: { kind: "claude", launch_args: [], max_turns: 30, max_open: 1 },
      board: { auto_start: true },
      sub_tickets: { max_parallel: 2, max_count: 4 },
      verification: {},
      skills: { optional: [] },
      agents: {
        claude: { command: "claude", models: [] },
        codex: { command: "codex", models: [] },
        agy: { command: "agy", models: [] },
      },
    });
    for (const role of Object.values(result.roles))
      expect(Object.hasOwn(role, "effort")).toBe(false);
    expect(Object.hasOwn(result.host ?? {}, "effort")).toBe(false);
  });

  it.each([
    "",
    "-high",
    "High",
    "HIGH",
    "high level",
    " high",
    "high ",
    "high\n",
    "high\r",
    "high\t",
    "hi\u0000gh",
    "hi\u0007gh",
    "high\u007f",
    "high\u2028",
    "high\u2029",
    "1high",
    "high.level",
  ])(
    "rejects invalid role and host effort %j with level guidance",
    (effort) => {
      for (const [input, path] of [
        [withRole({ effort }), ["roles", "worker", "effort"]],
        [
          {
            ...validConfig(),
            host: { kind: "claude", launch_args: [], effort },
          },
          ["host", "effort"],
        ],
      ] as const) {
        const result = configSchema.safeParse(input);
        expect(result.success).toBe(false);
        expect(result.error?.issues).toContainEqual(
          expect.objectContaining({
            path,
            message: expect.stringContaining("lowercase level"),
          }),
        );
      }
    },
  );

  it("offers vendor levels and accepts other well-formed effort levels", () => {
    expect(EFFORT_LEVELS).toEqual({
      claude: ["low", "medium", "high", "xhigh", "max"],
      codex: ["low", "medium", "high", "xhigh", "max"],
      agy: ["none", "low", "medium", "high", "xhigh", "max"],
    });
    for (const effort of [
      "ultra",
      "level2",
      "custom-level_2",
      ...EFFORT_LEVELS.agy,
    ]) {
      expect(effortSchema.parse(effort)).toBe(effort);
      for (const kind of kinds)
        expect(
          configSchema.parse(withRole({ kind, effort })).roles.worker?.effort,
        ).toBe(effort);
      expect(
        configSchema.parse({
          ...validConfig(),
          host: { kind: "claude", launch_args: [], effort },
        }).host?.effort,
      ).toBe(effort);
    }
  });

  it.each(kinds)(
    "rejects duplicate %s effort at role launch_args in every spelling",
    (kind) => {
      const forms =
        kind === "codex" ? [...effortArgs, ...codexEffortArgs] : effortArgs;
      for (const launch_args of forms) {
        const result = configSchema.safeParse(
          withRole({ kind, effort: "low", launch_args }),
        );
        expect(result.error?.issues).toContainEqual(
          expect.objectContaining({
            path: ["roles", "worker", "launch_args"],
            message:
              "The effort is set both in effort and in launch_args. Keep it in effort and remove the effort option from launch_args.",
          }),
        );
      }
    },
  );

  it.each(effortArgs)(
    "rejects duplicate host effort at launch_args (%s)",
    (...launch_args) => {
      const result = configSchema.safeParse({
        ...validConfig(),
        host: { kind: "claude", effort: "low", launch_args },
      });
      expect(result.error?.issues).toContainEqual(
        expect.objectContaining({
          path: ["host", "launch_args"],
          message:
            "The effort is set both in effort and in launch_args. Keep it in effort and remove the effort option from launch_args.",
        }),
      );
    },
  );

  it.each(kinds)(
    "rejects explicit %s role effort beside a missing or empty argument value",
    (kind) => {
      const forms =
        kind === "codex"
          ? [...emptyEffortArgs, ...emptyCodexEffortArgs]
          : emptyEffortArgs;
      for (const launch_args of forms) {
        const result = configSchema.safeParse(
          withRole({ kind, effort: "high", launch_args }),
        );
        expect(result.success, launch_args.join(" ")).toBe(false);
        expect(result.error?.issues).toContainEqual(
          expect.objectContaining({
            path: ["roles", "worker", "launch_args"],
            message: expect.stringContaining("Keep it in effort"),
          }),
        );
        const role = configSchema.parse(withRole({ kind, launch_args })).roles
          .worker;
        expect(role?.launch_args).toEqual(launch_args);
        expect(Object.hasOwn(role ?? {}, "effort")).toBe(false);
      }
    },
  );

  it("rejects explicit host effort beside a missing or empty argument value", () => {
    for (const launch_args of emptyEffortArgs) {
      const input = {
        ...validConfig(),
        host: { kind: "claude", launch_args },
      };
      const result = configSchema.safeParse({
        ...input,
        host: { ...input.host, effort: "high" },
      });
      expect(result.success, launch_args.join(" ")).toBe(false);
      expect(result.error?.issues).toContainEqual(
        expect.objectContaining({
          path: ["host", "launch_args"],
          message: expect.stringContaining("Keep it in effort"),
        }),
      );
      const host = configSchema.parse(input).host;
      expect(host?.launch_args).toEqual(launch_args);
      expect(Object.hasOwn(host ?? {}, "effort")).toBe(false);
    }
  });

  it.each(EFFORT_LEVELS.agy)(
    "rejects agy model suffix %s at effort in every model source",
    (level) => {
      const model = `gemini-x-${level}`;
      for (const source of [
        { model },
        { launch_args: ["--model", model] },
        { launch_args: [`--model=${model}`] },
      ]) {
        const result = configSchema.safeParse(
          withRole({ kind: "agy", effort: "low", ...source }),
        );
        expect(result.error?.issues).toContainEqual(
          expect.objectContaining({
            path: ["roles", "worker", "effort"],
            message: expect.stringContaining(
              "model's name already sets the effort level",
            ),
          }),
        );
      }
    },
  );

  it("keeps legacy argument and model efforts valid without an effort key", () => {
    for (const kind of kinds) {
      const forms =
        kind === "codex" ? [...effortArgs, ...codexEffortArgs] : effortArgs;
      for (const launch_args of forms)
        expect(
          configSchema.parse(
            withRole({ kind, model: "gemini-x-medium", launch_args }),
          ).roles.worker,
        ).toStrictEqual({
          instructions: "roles/worker.md",
          kind,
          model: "gemini-x-medium",
          launch_args,
        });
    }
    for (const launch_args of effortArgs)
      expect(
        configSchema.parse({
          ...validConfig(),
          host: { kind: "claude", launch_args },
        }).host,
      ).toStrictEqual({
        kind: "claude",
        launch_args,
        max_turns: 30,
        max_open: 1,
      });
    expect(
      configSchema.safeParse(
        withRole({ kind: "agy", launch_args: ["--model=gemini-x-high"] }),
      ).success,
    ).toBe(true);
  });

  it("allows explicit effort with models that do not encode an agy effort", () => {
    for (const kind of kinds)
      for (const model of [
        "gemini-x",
        "gemini-x-ultra",
        "high",
        "gemini-x-high-preview",
        ...(kind === "agy" ? [] : ["gemini-x-high"]),
      ])
        expect(
          configSchema.safeParse(withRole({ kind, model, effort: "high" }))
            .success,
        ).toBe(true);
    expect(
      configSchema.parse(
        withRole({
          kind: "agy",
          effort: "high",
          launch_args: ["--model=gemini-x-low", "--model=gemini-x"],
        }),
      ).roles.worker?.effort,
    ).toBe("high");
  });
});

describe("effort and model argument helpers", () => {
  it.each(kinds)(
    "detects %s options without recording missing or empty last values",
    (kind) => {
      for (const args of emptyEffortArgs) {
        expect(setsEffort(kind, args)).toBe(true);
        for (const launch_args of [args, ["--effort=high", ...args]]) {
          expect(effortInArgs(kind, launch_args)).toBeUndefined();
          expect(configuredEffort(kind, { launch_args })).toBeUndefined();
        }
      }
      for (const args of [["--model"], ["--model", ""], ["--model="]]) {
        expect(setsModel(kind, args)).toBe(true);
        for (const launch_args of [args, ["--model=example", ...args]]) {
          expect(modelInArgs(kind, launch_args)).toBeUndefined();
          expect(configuredModel(kind, { launch_args })).toBeUndefined();
        }
      }
      expect(setsEffort(kind, [])).toBe(false);
      expect(setsEffort(kind, ["--effortless=high"])).toBe(false);
      for (const args of effortArgs) expect(setsEffort(kind, args)).toBe(true);
    },
  );

  it.each(codexOverrides)(
    "detects empty Codex overrides without recording them (%s)",
    (form) => {
      for (const value of ["", '""', "''"]) {
        const effortArgs = form(`model_reasoning_effort = ${value}`);
        expect(setsEffort("codex", effortArgs)).toBe(true);
        expect(setsModel("codex", effortArgs)).toBe(false);
        const modelArgs = form(`model = ${value}`);
        expect(setsModel("codex", modelArgs)).toBe(true);
        expect(setsEffort("codex", modelArgs)).toBe(false);
        for (const launch_args of [
          effortArgs,
          ["--effort=high", ...effortArgs],
        ]) {
          expect(effortInArgs("codex", launch_args)).toBeUndefined();
          expect(configuredEffort("codex", { launch_args })).toBeUndefined();
        }
        for (const launch_args of [
          modelArgs,
          ["--model=example", ...modelArgs],
        ])
          expect(modelInArgs("codex", launch_args)).toBeUndefined();
      }
    },
  );

  it("does not record a missing or empty final Codex short model option", () => {
    for (const args of [["-m"], ["-m", ""], ["-m="]]) {
      expect(setsModel("codex", args)).toBe(true);
      expect(modelInArgs("codex", args)).toBeUndefined();
      expect(
        modelInArgs("codex", ["--model=example", ...args]),
      ).toBeUndefined();
    }
  });

  it.each(kinds)(
    "reads long model and effort options for %s; the last one wins",
    (kind) => {
      for (const args of effortArgs)
        expect(effortInArgs(kind, args)).toBe("high");
      for (const args of [["--model", "example"], ["--model=example"]]) {
        expect(modelInArgs(kind, args)).toBe("example");
        expect(setsModel(kind, args)).toBe(true);
      }
      expect(effortInArgs(kind, ["--effort=low", "--effort", "high"])).toBe(
        "high",
      );
      expect(effortInArgs(kind, ["--effort", "low", "--effort=high"])).toBe(
        "high",
      );
      expect(modelInArgs(kind, ["--model=first", "--model", "last"])).toBe(
        "last",
      );
      expect(modelInArgs(kind, ["--model", "first", "--model=last"])).toBe(
        "last",
      );
      expect(modelInArgs(kind, [])).toBeUndefined();
      expect(effortInArgs(kind, [])).toBeUndefined();
      expect(setsModel(kind, ["--model"])).toBe(true);
      expect(modelInArgs(kind, ["--model"])).toBeUndefined();
      expect(effortInArgs(kind, ["--effortless=high"])).toBeUndefined();
      expect(modelInArgs(kind, ["--models=example"])).toBeUndefined();
      expect(setsModel(kind, ["--models=example"])).toBe(false);
    },
  );

  it("reads every Codex override spelling with unquoted, single-quoted and double-quoted values", () => {
    for (const args of codexEffortArgs) {
      expect(effortInArgs("codex", args), args.join(" ")).toBe("high");
      expect(setsEffort("codex", args)).toBe(true);
      expect(modelInArgs("codex", args)).toBeUndefined();
      expect(setsModel("codex", args)).toBe(false);
    }
    for (const form of codexOverrides)
      for (const value of ["example", '"example"', "'example'"]) {
        const args = form(`model = ${value}`);
        expect(modelInArgs("codex", args), args.join(" ")).toBe("example");
        expect(setsModel("codex", args)).toBe(true);
        expect(effortInArgs("codex", args)).toBeUndefined();
      }
    for (const args of [["-m", "example"], ["-m=example"], ["-mexample"]]) {
      expect(modelInArgs("codex", args)).toBe("example");
      expect(setsModel("codex", args)).toBe(true);
    }
  });

  it("takes the last Codex setting across flags and config overrides", () => {
    expect(
      modelInArgs("codex", ["--model=first", "-msecond", "-c", 'model="last"']),
    ).toBe("last");
    expect(modelInArgs("codex", ["-cmodel=first", "--model=last"])).toBe(
      "last",
    );
    expect(modelInArgs("codex", ["--model=first", "-mlast"])).toBe("last");
    expect(
      effortInArgs("codex", [
        "--effort=low",
        "-c",
        'model_reasoning_effort="high"',
      ]),
    ).toBe("high");
    expect(
      effortInArgs("codex", ["-cmodel_reasoning_effort=low", "--effort=high"]),
    ).toBe("high");
    expect(
      effortInArgs("codex", [
        "-cmodel_reasoning_effort=low",
        "--config=model_reasoning_effort=high",
      ]),
    ).toBe("high");
  });

  it("keeps model detection aligned with setsModel for incomplete and unrelated options", () => {
    for (const args of [["--model"], ["-m"], ["--model="], ["-m="]])
      expect(setsModel("codex", args)).toBe(true);
    for (const args of [
      ["-c", " model=example"],
      ["-cmodel_provider=example"],
      ["--model-version=example"],
    ]) {
      expect(setsModel("codex", args)).toBe(false);
      expect(modelInArgs("codex", args)).toBeUndefined();
    }
  });

  it.each(["claude", "agy"] as const)(
    "ignores Codex-only options for %s",
    (kind) => {
      for (const args of codexEffortArgs)
        expect(effortInArgs(kind, args)).toBeUndefined();
      for (const args of [...codexEffortArgs, ...emptyCodexEffortArgs])
        expect(setsEffort(kind, args)).toBe(false);
      for (const form of codexOverrides) {
        const args = form("model=example");
        expect(modelInArgs(kind, args)).toBeUndefined();
        expect(setsModel(kind, args)).toBe(false);
      }
      for (const args of [["-m", "example"], ["-m=example"], ["-mexample"]]) {
        expect(modelInArgs(kind, args)).toBeUndefined();
        expect(setsModel(kind, args)).toBe(false);
      }
    },
  );

  it("extracts only a recognized final agy suffix with a non-empty family", () => {
    for (const effort of EFFORT_LEVELS.agy)
      expect(effortInModel("agy", `gemini-x-${effort}`)).toEqual({
        family: "gemini-x",
        effort,
      });
    for (const kind of kinds)
      for (const model of [
        undefined,
        "",
        "-high",
        "high",
        "gemini-x",
        "gemini-x-ultra",
        "gemini-x-high-preview",
      ])
        expect(effortInModel(kind, model)).toBeNull();
    for (const kind of ["claude", "codex"] as const)
      expect(effortInModel(kind, "gemini-x-high")).toBeNull();
  });
});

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

  it("takes a vendor's directory from the role and refuses relative, misplaced and old settings", async () => {
    const base = validConfig();
    const load = async (worker: Record<string, unknown>) => {
      await writeConfig({
        ...base,
        roles: { ...base.roles, worker: { ...base.roles.worker, ...worker } },
      });
      return (await loadConfig(projectRoot)).roles.worker;
    };
    // A shared file may name another system's path; it stays valid here.
    for (const path of ["~/work", "/accounts/work", "C:\\accounts\\work"]) {
      expect(
        (await load({ kind: "codex", codex_home: path }))?.codex_home,
      ).toBe(path);
      expect(
        (await load({ kind: "claude", claude_config_dir: path }))
          ?.claude_config_dir,
      ).toBe(path);
    }
    for (const path of ["", "work", "./work", "../work", "~", "~/", "~other/x"])
      await expect(load({ kind: "codex", codex_home: path })).rejects.toThrow(
        "roles.worker.codex_home",
      );
    await expect(load({ kind: "claude", codex_home: "~/x" })).rejects.toThrow(
      "codex_home is for codex roles",
    );
    await expect(
      load({ kind: "agy", claude_config_dir: "~/x" }),
    ).rejects.toThrow("claude_config_dir is for claude roles");
    await expect(load({ kind: "codex", home: "work" })).rejects.toThrow(
      "roles.worker.home: home and ~/.fenrir/homes.yaml are no longer used",
    );
  });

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
