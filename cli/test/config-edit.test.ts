import * as fs from "node:fs/promises";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parse, stringify } from "yaml";
import {
  type ConfigChange,
  ConfigEditError,
  type ConfigTarget,
  configRevision,
  editConfig,
  effortSchema,
  modelNameSchema,
  setConfigFields,
  setSettings,
} from "../src/config/index.js";

vi.mock("node:fs/promises", { spy: true });

const CONFIG = `# Team profile for acme-shop.
roles:
  # plan partner: a second vendor
  planner:
    packet: plan-partner
    kind: agy
    launch_args: []
  worker:
    packet: worker
    kind: codex
    model: model-a   # the worker's model
    launch_args: [--sandbox, workspace-write]
  pinned:
    packet: reviewer
    kind: codex
    launch_args: [--model, model-z]
plan_partner: planner
review:
  role: planner
  max_cycles: 2
`;

/** Lines that differ between two texts, in order. */
function changedLines(before: string, after: string): string[] {
  const a = before.split("\n");
  const b = after.split("\n");
  return [
    ...a.filter((line) => !b.includes(line)).map((line) => `- ${line}`),
    ...b.filter((line) => !a.includes(line)).map((line) => `+ ${line}`),
  ];
}

describe("setSettings", () => {
  it.each(["\n", "\r\n"])(
    "changes one value or adds one section and keeps every other byte (%j)",
    (eol) => {
      const before = `${CONFIG}host:
  kind: claude
  # the host's permissions
  launch_args: [--allowedTools, "Read,Bash(git:*),${"Bash(example:*),".repeat(12)}Edit"]
  max_turns: 30   # then it asks
`.replaceAll("\n", eol);
      expect(setSettings(before, { "review.max_cycles": 1 })).toBe(
        before.replace("max_cycles: 2", "max_cycles: 1"),
      );
      expect(setSettings(before, { "host.max_turns": 45 })).toBe(
        before.replace("max_turns: 30", "max_turns: 45"),
      );
      expect(setSettings(before, { "host.max_open": 3 })).toBe(
        before.replace("  kind: claude", `  max_open: 3${eol}  kind: claude`),
      );
      expect(setSettings(before, { "board.auto_start": false })).toBe(
        `${before}board:${eol}  auto_start: false${eol}`,
      );
      expect(
        setSettings(before.trimEnd(), {
          "sub_tickets.max_parallel": 3,
          "sub_tickets.max_count": 6,
        }),
      ).toBe(
        `${before.trimEnd()}${eol}sub_tickets:${eol}  max_count: 6${eol}  max_parallel: 3${eol}`,
      );
    },
  );

  it("edits sections in flow style and does not create a host", () => {
    const flow = `${CONFIG}board: {auto_start: true}\n`;
    const after = setSettings(flow, { "board.auto_start": false });
    expect(parse(after)).toEqual({
      ...parse(CONFIG),
      board: { auto_start: false },
    });
    expect(after).toContain("# plan partner: a second vendor");
    expect(() => setSettings(CONFIG, { "host.max_open": 2 })).toThrow(
      "Managed host is not configured.",
    );
  });
});

describe("setConfigFields model preservation", () => {
  it.each(["\n", "\r\n"])(
    "splices home insertion, replacement and removal without touching other bytes (%j)",
    (eol) => {
      const before = CONFIG.replaceAll("\n", eol);
      const target = { kind: "role", role: "worker" } as const;
      const inserted = setConfigFields(before, target, { home: "work" });
      expect(inserted).toBe(
        before.replace(
          `    packet: worker${eol}`,
          `    home: work${eol}    packet: worker${eol}`,
        ),
      );
      const commented = inserted.replace("home: work", "home: work  # account");
      expect(setConfigFields(commented, target, { home: "other" })).toBe(
        commented.replace("home: work", "home: other"),
      );
      expect(setConfigFields(commented, target, { home: null })).toBe(before);
      const flow = "roles: {worker: {kind: codex, packet: worker}}\n";
      expect(
        parse(setConfigFields(flow, target, { home: "work" })).roles.worker
          .home,
      ).toBe("work");
    },
  );
  it("changes only the model line and keeps every comment", () => {
    expect(
      changedLines(
        CONFIG,
        setConfigFields(
          CONFIG,
          { kind: "role", role: "planner" },
          { model: "model-b" },
        ),
      ),
    ).toEqual(["+     model: model-b"]);
    expect(
      changedLines(
        CONFIG,
        setConfigFields(
          CONFIG,
          { kind: "role", role: "worker" },
          { model: "model-c" },
        ),
      ),
    ).toEqual([
      "-     model: model-a   # the worker's model",
      "+     model: model-c   # the worker's model",
    ]);
    expect(
      changedLines(
        CONFIG,
        setConfigFields(
          CONFIG,
          { kind: "role", role: "worker" },
          { model: null },
        ),
      ),
    ).toEqual(["-     model: model-a   # the worker's model"]);
  });

  it("leaves flow sequences and spacing elsewhere exactly as written", () => {
    for (const [role, model] of [
      ["planner", "model-b"],
      ["worker", null],
      ["worker", "123"],
    ] as const) {
      const after = setConfigFields(CONFIG, { kind: "role", role }, { model });
      expect(after).toContain("launch_args: [--sandbox, workspace-write]");
      expect(after).toContain("launch_args: [--model, model-z]");
      expect(after.startsWith("# Team profile for acme-shop.")).toBe(true);
    }
    // A value YAML would read as another type is quoted.
    expect(
      setConfigFields(
        CONFIG,
        { kind: "role", role: "worker" },
        { model: "123" },
      ),
    ).toContain('model: "123"');
  });

  it("splices a file that uses anchors and aliases", () => {
    const aliases = Array.from({ length: 40 }, (_, n) => `x${n}: *args`).join(
      "\n",
    );
    const text = CONFIG.replace(
      "launch_args: [--sandbox, workspace-write]",
      "launch_args: &args [--sandbox, workspace-write]",
    ).concat(`extra:\n${aliases.replace(/^/gm, "  ")}\n`);
    expect(
      setConfigFields(
        text,
        { kind: "role", role: "planner" },
        { model: "model-b" },
      ),
    ).toBe(
      text.replace(
        "    packet: plan-partner\n",
        "    model: model-b\n    packet: plan-partner\n",
      ),
    );
  });

  it("refuses a role the file does not have", () => {
    expect(() =>
      setConfigFields(CONFIG, { kind: "role", role: "nobody" }, { model: "m" }),
    ).toThrow(ConfigEditError);
  });
});

describe("editConfig model preservation", () => {
  let root: string;
  let file: string;
  const edit = (role: string, model: string | null, revision?: string) =>
    editConfig(
      root,
      { kind: "role", role },
      { model },
      {
        expectedRevision: revision ?? configRevision(CONFIG),
      },
    );
  const rejects = async (promise: Promise<unknown>, code: string) => {
    await expect(promise).rejects.toMatchObject({ code });
    expect(await readFile(file, "utf8")).toBe(CONFIG);
  };

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "fenrir-edit-"));
    await mkdir(join(root, ".fenrir"));
    file = join(root, ".fenrir/config.yaml");
    await writeFile(file, CONFIG);
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  });

  it("validates homes for the role vendor, allows clearing and keeps model locks independent", async () => {
    const homes = join(root, "homes.yaml");
    vi.stubEnv("FENRIR_HOMES_FILE", homes);
    await writeFile(
      homes,
      stringify({ codex: { work: join(root, "account") } }),
    );
    const target = { kind: "role", role: "pinned" } as const;
    const save = async (home: string | null, role: string = target.role) =>
      editConfig(
        root,
        { kind: "role", role },
        { home },
        { expectedRevision: configRevision(await readFile(file, "utf8")) },
      );
    await save("work");
    expect(parse(await readFile(file, "utf8")).roles.pinned.home).toBe("work");
    for (const role of ["pinned", "planner"])
      await expect(save("missing", role)).rejects.toMatchObject({
        code: "unknownHome",
        status: 422,
      });
    await expect(save("work", "planner")).rejects.toMatchObject({
      code: "unknownHome",
      status: 422,
    });
    await writeFile(homes, "codex: [");
    await expect(save("work")).rejects.toMatchObject({
      code: "unknownHome",
      status: 422,
    });
    await save("   ");
    expect(parse(await readFile(file, "utf8")).roles.pinned).not.toHaveProperty(
      "home",
    );
  });

  it("writes the new model atomically and returns the new revision", async () => {
    const result = await edit("planner", "model-b");
    const text = await readFile(file, "utf8");
    expect(text).toContain("model: model-b");
    expect(result).toMatchObject({
      legacy: false,
      revision: configRevision(text),
    });
    expect(await readdir(join(root, ".fenrir"))).toEqual(["config.yaml"]);
  });

  it("keeps the file's permissions", async () => {
    if (process.platform === "win32") return;
    const { chmod } = await import("node:fs/promises");
    // 0o664 has a group write bit that the usual umask (0o022) would drop.
    for (const mode of [0o640, 0o664]) {
      await writeFile(file, CONFIG);
      await chmod(file, mode);
      await edit("planner", "model-b");
      expect((await stat(file)).mode & 0o777).toBe(mode);
    }
  });

  it("refuses a stale revision, unknown roles, bad names and models set in launch_args", async () => {
    await rejects(edit("planner", "model-b", "0".repeat(64)), "configConflict");
    await rejects(edit("nobody", "model-b"), "unknownRole");
    await rejects(edit("planner", "-m"), "invalidModel");
    await rejects(edit("planner", "a\u0007b"), "invalidModel");
    await rejects(edit("pinned", "model-b"), "modelInLaunchArgs");
    // A locked role is not cleared either.
    await rejects(edit("pinned", null), "modelInLaunchArgs");
    // Names of Object.prototype members are not roles.
    await rejects(edit("toString", "model-b"), "unknownRole");
    await rejects(edit("constructor", null), "unknownRole");
  });

  it("edits the legacy file in place and never creates run state", async () => {
    await rm(join(root, ".fenrir"), { recursive: true });
    await mkdir(join(root, ".agents"));
    const legacy = join(root, ".agents/fenrir.yaml");
    await writeFile(legacy, CONFIG);
    const result = await edit("worker", null);
    expect(result.legacy).toBe(true);
    expect(await readFile(legacy, "utf8")).not.toContain("model-a");
    await expect(stat(join(root, ".fenrir"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("writes the trimmed name, and treats alias bombs as an invalid file", async () => {
    await edit("planner", "  model-b  ");
    expect(await readFile(file, "utf8")).toContain("    model: model-b\n");
    const bomb = `a: &a [x, x, x, x, x, x, x, x, x, x]
b: &b [*a, *a, *a, *a, *a, *a, *a, *a, *a, *a]
c: &c [*b, *b, *b, *b, *b, *b, *b, *b, *b, *b]
d: [*c, *c, *c, *c, *c, *c, *c, *c, *c, *c]
`;
    await writeFile(file, CONFIG + bomb);
    await expect(
      editConfig(
        root,
        { kind: "role", role: "planner" },
        { model: "m" },
        {
          expectedRevision: configRevision(CONFIG + bomb),
        },
      ),
    ).rejects.toMatchObject({ code: "configInvalid", status: 422 });
  });

  it("reports a missing configuration", async () => {
    await rm(file);
    await expect(edit("planner", "m")).rejects.toMatchObject({
      code: "configMissing",
      status: 422,
    });
  });
});

const WITH_HOST = `${CONFIG}# Managed conversation
host:
  kind: 'claude' # keep quotes

  launch_args: []
`;
const TARGETS: ConfigTarget[] = [
  { kind: "role", role: "planner" },
  { kind: "host" },
];

describe("setConfigFields", () => {
  it.each(TARGETS)(
    "preserves every unrelated byte while setting, replacing and removing both fields for $kind",
    (target) => {
      for (const eol of ["\n", "\r\n"]) {
        const text = WITH_HOST.replace(/\n/g, eol);
        const first =
          target.kind === "host"
            ? "  kind: 'claude' # keep quotes"
            : "    packet: plan-partner";
        const indent = target.kind === "host" ? "  " : "    ";
        const added = setConfigFields(text, target, {
          model: "123",
          effort: "high",
        });
        expect(added).toBe(
          text.replace(
            first,
            `${indent}model: "123"${eol}${indent}effort: high${eol}${first}`,
          ),
        );
        const decorated = added.replace(
          `${indent}effort: high`,
          `${indent}effort: high  # keep effort comment`,
        );
        const replaced = setConfigFields(decorated, target, {
          model: "model-b",
          effort: "low",
        });
        expect(replaced).toBe(
          decorated
            .replace(`${indent}model: "123"`, `${indent}model: model-b`)
            .replace(`${indent}effort: high`, `${indent}effort: low`),
        );
        expect(setConfigFields(replaced, target, { model: null })).toBe(
          replaced.replace(`${indent}model: model-b${eol}`, ""),
        );
        expect(setConfigFields(replaced, target, { effort: null })).toBe(
          replaced.replace(
            `${indent}effort: low  # keep effort comment${eol}`,
            "",
          ),
        );
        expect(
          setConfigFields(replaced, target, { model: null, effort: null }),
        ).toBe(text);
        expect(setConfigFields(text, target, { effort: null })).toBe(text);
      }
    },
  );

  it.each(TARGETS)(
    "inserts effort below model or above the first key for $kind",
    (target) => {
      const first =
        target.kind === "host"
          ? "  kind: 'claude' # keep quotes"
          : "    packet: plan-partner";
      const indent = target.kind === "host" ? "  " : "    ";
      expect(setConfigFields(WITH_HOST, target, { effort: "high" })).toBe(
        WITH_HOST.replace(first, `${indent}effort: high\n${first}`),
      );
      const withModel = WITH_HOST.replace(
        first,
        `${first}\n${indent}model: 'model-a' # model comment`,
      );
      expect(setConfigFields(withModel, target, { effort: "high" })).toBe(
        withModel.replace(
          `${indent}model: 'model-a' # model comment\n`,
          `${indent}model: 'model-a' # model comment\n${indent}effort: high\n`,
        ),
      );
    },
  );

  it("inserts effort after a model at end of file without a newline", () => {
    const text = `${WITH_HOST}  model: model-a`;
    expect(setConfigFields(text, { kind: "host" }, { effort: "high" })).toBe(
      `${text}\n  effort: high`,
    );
  });

  it.each(TARGETS)("falls back for flow mappings for $kind", (target) => {
    const text =
      target.kind === "host"
        ? `${CONFIG}host: { kind: claude, launch_args: [] }\n`
        : CONFIG.replace(
            "  planner:\n    packet: plan-partner\n    kind: agy\n    launch_args: []",
            "  planner: { packet: plan-partner, kind: agy, launch_args: [] }",
          );
    const section = (value: string) => {
      const config = parse(value);
      return target.kind === "host" ? config.host : config.roles.planner;
    };
    const before = section(text);
    const added = setConfigFields(text, target, {
      model: "model-a",
      effort: "high",
    });
    expect(section(added)).toEqual({
      ...before,
      model: "model-a",
      effort: "high",
    });
    const replaced = setConfigFields(added, target, {
      model: "model-b",
      effort: "low",
    });
    expect(section(replaced)).toEqual({
      ...before,
      model: "model-b",
      effort: "low",
    });
    expect(
      section(setConfigFields(replaced, target, { model: null, effort: null })),
    ).toEqual(before);
  });

  it("refuses missing targets including prototype names without creating them", () => {
    for (const [target, code] of [
      [{ kind: "host" }, "hostMissing"],
      [{ kind: "role", role: "nobody" }, "unknownRole"],
      [{ kind: "role", role: "toString" }, "unknownRole"],
    ] as const) {
      expect(() => setConfigFields(CONFIG, target, { effort: "high" })).toThrow(
        expect.objectContaining({ code, status: 404 }),
      );
    }
  });

  it.each(TARGETS)("leaves an empty change untouched for $kind", (target) => {
    expect(setConfigFields(WITH_HOST, target, {})).toBe(WITH_HOST);
  });
});

describe("editConfig", () => {
  let root: string;
  let file: string;
  const edit = async (target: ConfigTarget, change: ConfigChange) =>
    editConfig(root, target, change, {
      expectedRevision: configRevision(await readFile(file, "utf8")),
    });
  const rejects = async (
    target: ConfigTarget,
    change: ConfigChange,
    code: string,
    status = 422,
    message?: string,
  ) => {
    const before = await readFile(file, "utf8");
    await expect(edit(target, change)).rejects.toMatchObject({
      code,
      status,
      ...(message === undefined ? {} : { message }),
    });
    expect(await readFile(file, "utf8")).toBe(before);
    expect(await readdir(join(root, ".fenrir"))).toEqual(["config.yaml"]);
  };

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "fenrir-fields-"));
    await mkdir(join(root, ".fenrir"));
    file = join(root, ".fenrir/config.yaml");
    await writeFile(file, WITH_HOST);
  });
  afterEach(async () => {
    vi.clearAllMocks();
    await rm(root, { recursive: true, force: true });
  });

  it.each(TARGETS)(
    "applies both fields in one atomic write for $kind",
    async (target) => {
      const write = vi.mocked(fs.writeFile);
      const rename = vi.mocked(fs.rename);
      for (const change of [
        { model: "model-a", effort: "high" },
        { model: "model-b", effort: "low" },
        { model: null, effort: null },
      ]) {
        write.mockClear();
        rename.mockClear();
        const before = await readFile(file, "utf8");
        const result = await edit(target, change);
        const text = await readFile(file, "utf8");
        expect(text).toBe(setConfigFields(before, target, change));
        expect(result).toEqual({
          path: file,
          legacy: false,
          revision: configRevision(text),
          text,
        });
        expect(write).toHaveBeenCalledTimes(1);
        expect(rename).toHaveBeenCalledTimes(1);
      }
      await rejects(
        target,
        { model: "model-c", effort: "HIGH" },
        "invalidEffort",
      );
      expect(write).toHaveBeenCalledTimes(1);
      expect(rename).toHaveBeenCalledTimes(1);
    },
  );

  it.each(TARGETS)(
    "checks launch argument ownership separately for $kind",
    async (target) => {
      const first =
        target.kind === "host"
          ? "\n  launch_args: []"
          : "\n    launch_args: []";
      const effortArgs = WITH_HOST.replace(
        first,
        first.replace("[]", "[--effort, high]"),
      );
      await writeFile(file, effortArgs);
      await rejects(target, { effort: "low" }, "effortInLaunchArgs");
      await rejects(target, { effort: null }, "effortInLaunchArgs");
      await edit(target, { model: "model-a" });
      await edit(target, { model: null });
      const modelArgs = WITH_HOST.replace(
        first,
        first.replace("[]", "[--model, model-z]"),
      );
      await writeFile(file, modelArgs);
      await rejects(target, { model: "model-b" }, "modelInLaunchArgs");
      await rejects(target, { model: null }, "modelInLaunchArgs");
      await edit(target, { effort: "low" });
      await edit(target, { effort: null });
    },
  );

  it.each(TARGETS)(
    "locks missing and empty launch argument values for $kind",
    async (target) => {
      for (const field of ["model", "effort"] as const) {
        for (const launch_args of [
          [`--${field}`],
          [`--${field}`, ""],
          [`--${field}=`],
        ]) {
          const config = parse(WITH_HOST);
          const current =
            target.kind === "host" ? config.host : config.roles[target.role];
          current.launch_args = launch_args;
          await writeFile(file, stringify(config));
          const code =
            field === "model" ? "modelInLaunchArgs" : "effortInLaunchArgs";
          await rejects(target, { [field]: null }, code);
          await rejects(
            target,
            { [field]: field === "model" ? "model-b" : "high" },
            code,
          );
        }
      }
    },
  );

  it("locks empty Codex effort overrides in every spelling", async () => {
    const target: ConfigTarget = { kind: "role", role: "worker" };
    for (const value of ["", '""', "''"]) {
      const override = `model_reasoning_effort=${value}`;
      for (const launch_args of [
        ["-c", override],
        ["--config", override],
        [`-c${override}`],
        [`-c=${override}`],
        [`--config=${override}`],
      ]) {
        const config = parse(WITH_HOST);
        config.roles.worker.launch_args = launch_args;
        await writeFile(file, stringify(config));
        await rejects(target, { effort: "high" }, "effortInLaunchArgs");
        await rejects(target, { effort: null }, "effortInLaunchArgs");
      }
    }
  });

  it("leaves both fields unchanged and removes the temporary file when replacement fails", async () => {
    const error = Object.assign(new Error("Replacement failed."), {
      code: "EIO",
    });
    vi.mocked(fs.rename).mockRejectedValueOnce(error);
    await expect(
      edit({ kind: "host" }, { model: "model-b", effort: "high" }),
    ).rejects.toBe(error);
    expect(await readFile(file, "utf8")).toBe(WITH_HOST);
    expect(await readdir(join(root, ".fenrir"))).toEqual(["config.yaml"]);
  });

  it("recognizes Codex effort overrides independently of model overrides", async () => {
    const target: ConfigTarget = { kind: "role", role: "worker" };
    await writeFile(
      file,
      WITH_HOST.replace(
        "launch_args: [--sandbox, workspace-write]",
        "launch_args: [-c, 'model_reasoning_effort=\"high\"']",
      ),
    );
    await rejects(target, { effort: null }, "effortInLaunchArgs");
    await edit(target, { model: "model-b" });
    await writeFile(
      file,
      WITH_HOST.replace(
        "    model: model-a   # the worker's model\n",
        "",
      ).replace(
        "launch_args: [--sandbox, workspace-write]",
        "launch_args: [-cmodel=model-z]",
      ),
    );
    await rejects(target, { model: null }, "modelInLaunchArgs");
    await edit(target, { effort: "low" });
  });

  it("rejects effort encoded in an agy model and allows removing explicit effort together", async () => {
    const target: ConfigTarget = { kind: "role", role: "planner" };
    await rejects(
      target,
      { model: "gemini-high", effort: "low" },
      "effortInModel",
    );
    await edit(target, { model: "gemini-high" });
    await rejects(target, { effort: "low" }, "effortInModel");
    await edit(target, { model: "gemini", effort: "low" });
    await rejects(target, { model: "gemini-high" }, "effortInModel");
    await edit(target, { model: "gemini-high", effort: null });
    expect(await readFile(file, "utf8")).toContain("model: gemini-high");
    expect(await readFile(file, "utf8")).not.toContain("effort:");
    await writeFile(
      file,
      WITH_HOST.replace(
        "    launch_args: []",
        "    launch_args: [--model, gemini-high]",
      ),
    );
    await rejects(target, { effort: "low" }, "effortInModel");
    await edit(target, { effort: null });
  });

  it("reports missing host and unknown roles including prototype names", async () => {
    await writeFile(file, CONFIG);
    await rejects({ kind: "host" }, { model: "model-b" }, "hostMissing", 404);
    for (const role of ["nobody", "toString", "constructor"])
      await rejects(
        { kind: "role", role },
        { effort: "low" },
        "unknownRole",
        404,
      );
  });

  it.each(TARGETS)(
    "reports the schema message for invalid fields for $kind",
    async (target) => {
      for (const model of ["", "-m", "a\u0007b"]) {
        const checked = modelNameSchema.safeParse(model);
        if (checked.success)
          throw new Error("Expected an invalid model fixture.");
        await rejects(
          target,
          { model },
          "invalidModel",
          422,
          checked.error.issues[0]?.message,
        );
      }
      for (const effort of ["", "HIGH", " high", "high\n"]) {
        const checked = effortSchema.safeParse(effort);
        if (checked.success)
          throw new Error("Expected an invalid effort fixture.");
        await rejects(
          target,
          { effort },
          "invalidEffort",
          422,
          checked.error.issues[0]?.message,
        );
      }
    },
  );

  it.each(TARGETS)(
    "returns the current text and revision without writing an empty change for $kind",
    async (target) => {
      const write = vi.mocked(fs.writeFile).mockClear();
      const rename = vi.mocked(fs.rename).mockClear();
      expect(await edit(target, {})).toEqual({
        path: file,
        legacy: false,
        revision: configRevision(WITH_HOST),
        text: WITH_HOST,
      });
      expect(write).not.toHaveBeenCalled();
      expect(rename).not.toHaveBeenCalled();
    },
  );
});
