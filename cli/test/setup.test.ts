import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import { parse, stringify } from "yaml";
import type { AgentProbe } from "../src/adapters/probe.js";
import { type SetupIO, setup } from "../src/commands/setup.js";
import { configSchema, loadConfig } from "../src/config/index.js";
import { samePath } from "../src/run/paths.js";
import { draftConfig } from "../src/setup/draft.js";
import { planMigration } from "../src/setup/migrate.js";
import { checkInstalledSkills, skillDirs } from "../src/skills/install.js";
import { bundledSkillDir, SKILL_ENTRIES } from "../src/skills/paths.js";
import { createRepoTemplate, type RepoTemplate } from "./helpers/git-repo.js";

const BYPASS =
  /dangerously|--yolo|--full-auto|danger-full-access|bypassPermissions/;
const probe = (
  kind: AgentProbe["kind"],
  auth: AgentProbe["auth"] = "ok",
): AgentProbe => ({ kind, version: "1.0.0", auth });
const packet = (name: string) =>
  readFile(join(bundledSkillDir("fenrir"), "roles", `${name}.md`), "utf8");

let home: string;
let lines: string[];
let projectTemplate: RepoTemplate;

function io(overrides: Partial<SetupIO> = {}): Partial<SetupIO> {
  return {
    isTTY: false,
    confirm: async () => {
      throw new Error("Not asked in this test.");
    },
    choose: async () => {
      throw new Error("Not asked in this test.");
    },
    out: (line) => lines.push(line),
    home,
    skillsDir: join(home, ".agents", "skills"),
    claudeSkillsDir: join(home, ".claude", "skills"),
    env: {},
    probeAgents: async () => [probe("codex"), probe("agy", "unchecked")],
    ...overrides,
  };
}

beforeEach(async () => {
  home = await realpath(await mkdtemp(join(tmpdir(), "fenrir-setup-")));
  await mkdir(join(home, ".claude"));
  lines = [];
});

beforeAll(async () => {
  projectTemplate = await createRepoTemplate({
    files: { ".gitignore": "node_modules/\n" },
  });
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

afterAll(async () => projectTemplate.dispose());

describe("setup: skills", () => {
  it("installs the bundled skills, links them for Claude Code, then reports them current", async () => {
    expect(
      (await setup({ yes: true, skillsOnly: true }, home, io())).exitCode,
    ).toBe(0);
    for (const { name } of SKILL_ENTRIES) {
      const link = join(home, ".claude", "skills", name);
      expect((await lstat(link)).isSymbolicLink()).toBe(true);
      expect(
        samePath(
          await realpath(link),
          await realpath(join(home, ".agents", "skills", name)),
        ),
      ).toBe(true);
    }
    expect(
      (await checkInstalledSkills(join(home, ".agents", "skills"))).map(
        (skill) => skill.state,
      ),
    ).toEqual(SKILL_ENTRIES.map(() => "ok"));

    lines = [];
    expect((await setup({ skillsOnly: true }, home, io())).exitCode).toBe(0);
    expect(lines.every((line) => line.startsWith("ok "))).toBe(true);
  });

  it("replaces a changed installed skill only with consent", async () => {
    await setup({ yes: true, skillsOnly: true }, home, io());
    const changed = join(home, ".agents", "skills", "fenrir", "SKILL.md");
    await writeFile(changed, "edited");

    lines = [];
    expect((await setup({ skillsOnly: true }, home, io())).exitCode).toBe(1);
    expect(await readFile(changed, "utf8")).toBe("edited");
    expect(lines).toContain("  changed: SKILL.md");
    expect(lines.at(-1)).toBe(
      "Rerun with --yes to apply, or --dry-run to preview.",
    );

    expect(
      (await setup({ skillsOnly: true, dryRun: true }, home, io())).exitCode,
    ).toBe(0);
    expect(await readFile(changed, "utf8")).toBe("edited");

    await setup({ skillsOnly: true, yes: true }, home, io());
    expect(await readFile(changed, "utf8")).toBe(
      await readFile(join(bundledSkillDir("fenrir"), "SKILL.md"), "utf8"),
    );
  });

  it("replaces an old Claude Code copy with a link only when the user agrees", async () => {
    await setup({ yes: true, skillsOnly: true }, home, io());
    const copy = join(home, ".claude", "skills", "fenrir");
    await rm(copy, { recursive: true });
    await mkdir(copy);
    await writeFile(join(copy, "SKILL.md"), "old copy");

    const declined = await setup(
      { skillsOnly: true },
      home,
      io({ isTTY: true, confirm: async () => false }),
    );
    expect(declined.exitCode).toBe(0);
    expect((await lstat(copy)).isSymbolicLink()).toBe(false);

    await setup(
      { skillsOnly: true },
      home,
      io({ isTTY: true, confirm: async () => true }),
    );
    expect((await lstat(copy)).isSymbolicLink()).toBe(true);
  });

  it("repairs a link whose target is gone and leaves a foreign link alone", async () => {
    const claude = join(home, ".claude", "skills");
    await mkdir(claude, { recursive: true });
    const elsewhere = join(home, "elsewhere");
    const gone = join(home, "gone");
    await mkdir(elsewhere);
    await mkdir(gone);
    const type = process.platform === "win32" ? "junction" : "dir";
    await symlink(gone, join(claude, "fenrir"), type);
    await symlink(elsewhere, join(claude, "dev-sop"), type);
    await rm(gone, { recursive: true });

    await setup({ yes: true, skillsOnly: true }, home, io());
    expect(
      samePath(
        await realpath(join(claude, "fenrir")),
        await realpath(join(home, ".agents", "skills", "fenrir")),
      ),
    ).toBe(true);
    expect(samePath(await realpath(join(claude, "dev-sop")), elsewhere)).toBe(
      true,
    );
    expect(lines.some((line) => line.startsWith("warn claude.dev-sop"))).toBe(
      true,
    );
  });

  it("leaves Claude Code alone when it is not installed", async () => {
    await rm(join(home, ".claude"), { recursive: true });
    await setup(
      { yes: true, skillsOnly: true },
      home,
      io({ probeAgents: async () => [probe("codex")] }),
    );
    await expect(lstat(join(home, ".claude"))).rejects.toThrow();
  });

  it("never touches the shared copy when Claude Code's directory links to it", async () => {
    const shared = join(home, ".agents", "skills");
    await mkdir(shared, { recursive: true });
    await symlink(
      shared,
      join(home, ".claude", "skills"),
      process.platform === "win32" ? "junction" : "dir",
    );
    expect(
      (await setup({ yes: true, skillsOnly: true }, home, io())).exitCode,
    ).toBe(0);
    for (const { name } of SKILL_ENTRIES) {
      const dir = join(shared, name);
      expect((await lstat(dir)).isSymbolicLink()).toBe(false);
      expect(await readFile(join(dir, "SKILL.md"), "utf8")).toBe(
        await readFile(join(bundledSkillDir(name), "SKILL.md"), "utf8"),
      );
    }
    expect(lines).toContain(
      `ok claude.fenrir: ${join(home, ".claude", "skills", "fenrir")} is the shared copy.`,
    );
  });

  it("treats blank skill directory settings as unset and resolves relative ones", () => {
    const dirs = skillDirs(
      { FENRIR_SKILLS_DIR: "  ", FENRIR_CLAUDE_SKILLS_DIR: "rel/claude" },
      home,
    );
    expect(dirs.skillsDir).toBe(join(home, ".agents", "skills"));
    expect(dirs.claudeSkillsDir).toBe(resolve("rel/claude"));
  });

  it("reports a missing bundled skill as an error, not as a missing installed copy", async () => {
    const installed = join(home, "installed");
    for (const { name } of SKILL_ENTRIES)
      await mkdir(join(installed, name), { recursive: true });
    await expect(
      checkInstalledSkills(installed, (name) => join(home, "absent", name)),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("rejects --skills-only with --config-only", async () => {
    expect(
      (await setup({ skillsOnly: true, configOnly: true }, home, io()))
        .exitCode,
    ).toBe(1);
  });
});

describe("setup: project", () => {
  let root: string;
  const ignoreFiles = async () =>
    Promise.all(
      [".gitignore", ".git/info/exclude"].map((file) =>
        readFile(join(root, file), "utf8").catch(() => null),
      ),
    );

  beforeEach(async () => {
    root = await projectTemplate.copy("fenrir-setup-project");
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true, maxRetries: 20 });
  });

  it("adds a managed host only on request, keeping the file as written", async () => {
    await writeFile(
      join(root, "package.json"),
      JSON.stringify({ scripts: { test: "vitest" } }),
    );
    const config = join(root, ".fenrir/config.yaml");
    await setup({ configOnly: true, yes: true }, root, io());
    const before = await readFile(config, "utf8");
    expect((await loadConfig(root)).host).toBeUndefined();

    const options = { configOnly: true, host: true };
    expect((await setup(options, root, io())).exitCode).toBe(1);
    expect(await readFile(config, "utf8")).toBe(before);

    await setup({ ...options, yes: true }, root, io());
    const after = await readFile(config, "utf8");
    expect(after.startsWith(before.trimEnd())).toBe(true);
    const args = (await loadConfig(root)).host?.launch_args ?? [];
    const allowed = args[args.indexOf("--allowedTools") + 1];
    expect(allowed).toContain("Bash(npm run test:*)");
    expect(allowed).toContain("Bash(fenrir ticket:*)");
    expect(allowed).not.toContain("merge");
    expect(args[args.indexOf("--permission-mode") + 1]).toBe("default");

    await setup({ ...options, yes: true }, root, io());
    expect(await readFile(config, "utf8")).toBe(after);
  });

  it("drafts a configuration and writes it only when applied", async () => {
    await writeFile(
      join(root, "package.json"),
      JSON.stringify({ scripts: { lint: "biome check", test: "vitest" } }),
    );
    await writeFile(join(root, "pnpm-lock.yaml"), "");
    const before = await ignoreFiles();
    const config = join(root, ".fenrir/config.yaml");

    expect(
      (await setup({ configOnly: true, dryRun: true }, root, io())).exitCode,
    ).toBe(0);
    await expect(readFile(config)).rejects.toThrow();
    expect((await setup({ configOnly: true }, root, io())).exitCode).toBe(1);
    await expect(readFile(config)).rejects.toThrow();

    expect(
      (await setup({ configOnly: true, yes: true }, root, io())).exitCode,
    ).toBe(0);
    const loaded = await loadConfig(root);
    expect(loaded.roles.worker).toMatchObject({
      packet: "worker",
      kind: "codex",
    });
    expect(loaded.verification).toEqual({
      lint: "pnpm lint",
      test: "pnpm test",
      full: ["pnpm lint", "pnpm test"],
    });
    expect(await ignoreFiles()).toEqual(before);
  });

  describe("separate sessions", () => {
    const separate = { configOnly: true, yes: true, separateSessions: true };
    const directory = () => join(home, ".fenrir", "codex-worker");

    it("creates the directory with the user's settings, never the login", async () => {
      await mkdir(join(home, ".codex"));
      await writeFile(join(home, ".codex", "config.toml"), 'model = "m"\n');
      await writeFile(join(home, ".codex", "auth.json"), "{}");
      expect((await setup(separate, root, io())).exitCode).toBe(0);
      expect((await loadConfig(root)).roles.worker).toMatchObject({
        codex_home: "~/.fenrir/codex-worker",
      });
      expect(await readdir(directory())).toEqual(["config.toml"]);
      expect(lines.join("\n")).toContain("codex login");
    });

    it("copies from the directory the user's own CLI is set to", async () => {
      const own = join(home, "own");
      await mkdir(own);
      await writeFile(join(own, "config.toml"), "own");
      await setup(separate, root, io({ env: { CODEX_HOME: own } }));
      expect(await readFile(join(directory(), "config.toml"), "utf8")).toBe(
        "own",
      );
    });

    it("uses an existing directory as it is", async () => {
      await mkdir(join(home, ".codex"));
      await writeFile(join(home, ".codex", "config.toml"), "new");
      await mkdir(directory(), { recursive: true });
      await writeFile(join(directory(), "config.toml"), "old");
      expect((await setup(separate, root, io())).exitCode).toBe(0);
      expect(await readFile(join(directory(), "config.toml"), "utf8")).toBe(
        "old",
      );
    });

    it("adds the field to an existing configuration, keeping the rest", async () => {
      await setup({ configOnly: true, yes: true }, root, io());
      const config = join(root, ".fenrir/config.yaml");
      const before = (await readFile(config, "utf8")).split("\n");
      expect(lines.join("\n")).toContain("fenrir setup --separate-sessions");
      await setup(separate, root, io());
      const after = (await readFile(config, "utf8")).split("\n");
      expect(after.filter((line) => !before.includes(line))).toEqual([
        "    codex_home: ~/.fenrir/codex-worker",
      ]);
      expect(after).toHaveLength(before.length + 1);
      // Again, for example on a second computer: nothing left to change.
      await setup(separate, root, io());
      expect((await readFile(config, "utf8")).split("\n")).toEqual(after);
    });

    it("asks in a terminal only, and writes nothing for a no or a dry run", async () => {
      const asked: string[] = [];
      const answers = [false, true];
      const terminal = io({
        isTTY: true,
        choose: async (_question, _options, preset) => preset,
        confirm: async (question) => {
          asked.push(question);
          return answers.shift() ?? false;
        },
      });
      await setup({ ...separate, dryRun: true }, root, terminal);
      expect(asked).toEqual([]);
      await setup({ configOnly: true }, root, terminal);
      expect(asked[0]).toContain("out of ~/.codex?");
      expect((await loadConfig(root)).roles.worker).not.toHaveProperty(
        "codex_home",
      );
      await expect(readdir(join(home, ".fenrir"))).rejects.toThrow();
    });

    it("supports a Claude Code worker, and says that agy has no directory", async () => {
      const claude = io({ probeAgents: async () => [probe("claude")] });
      await setup(separate, root, claude);
      expect((await loadConfig(root)).roles.worker).toMatchObject({
        claude_config_dir: "~/.fenrir/claude-worker",
      });
      await rm(join(root, ".fenrir"), { recursive: true });
      const agy = io({ probeAgents: async () => [probe("agy", "unchecked")] });
      expect((await setup(separate, root, agy)).exitCode).toBe(0);
      expect(lines.join("\n")).toContain("agy has no setting");
      expect((await loadConfig(root)).roles.worker?.kind).toBe("agy");
    });
  });

  describe("choosing the agents", () => {
    const all = async () => [
      probe("codex"),
      probe("claude"),
      probe("agy", "unchecked"),
    ];
    const run = (
      options: Parameters<typeof setup>[0],
      platform: NodeJS.Platform = "linux",
    ) =>
      setup(
        { configOnly: true, yes: true, ...options },
        root,
        io({ probeAgents: all, platform }),
      );
    const kinds = async () =>
      Object.fromEntries(
        Object.entries((await loadConfig(root)).roles).map(([name, role]) => [
          name,
          role.kind,
        ]),
      );

    it("drafts the chosen agents with the launch args of their role", async () => {
      await run({ worker: "agy", reviewer: "codex" });
      const { roles } = await loadConfig(root);
      expect(roles.worker).toMatchObject({
        kind: "agy",
        launch_args: ["--dangerously-skip-permissions"],
      });
      for (const role of [roles.reviewer, roles.planner])
        expect(role).toMatchObject({
          kind: "codex",
          launch_args: ["--sandbox", "read-only"],
        });
    });

    it("asks in a terminal and suggests another vendor for the review", async () => {
      const asked: [string, string][] = [];
      await setup(
        { configOnly: true },
        root,
        io({
          isTTY: true,
          probeAgents: all,
          confirm: async (question) => question.startsWith("Write"),
          choose: async (question, _options, preset) => {
            asked.push([question, preset]);
            return question.includes("writes") ? "agy" : preset;
          },
        }),
      );
      expect(asked.map(([, preset]) => preset)).toEqual(["codex", "claude"]);
      expect(await kinds()).toEqual({
        planner: "claude",
        worker: "agy",
        reviewer: "claude",
      });
    });

    it("swaps the agents of an existing configuration and drops vendor settings", async () => {
      const config = join(root, ".fenrir/config.yaml");
      await mkdir(join(root, ".fenrir"));
      await writeFile(
        config,
        [
          "# Our agents.",
          "roles:",
          "  planner: { packet: plan-partner, kind: claude }",
          "  worker:",
          "    packet: worker # keep this note",
          "    kind: codex",
          "    model: example-model",
          "    effort: high",
          "    codex_home: ~/.fenrir/codex-worker",
          "    launch_args: [--sandbox, workspace-write]",
          "  reviewer:",
          "    packet: reviewer",
          "    kind: agy",
          "plan_partner: planner",
          "review: { role: reviewer, max_cycles: 2 }",
          "",
        ].join("\r\n"),
      );
      const before = await readFile(config, "utf8");
      const swap = { worker: "agy", reviewer: "codex" } as const;
      await run({ ...swap, dryRun: true });
      expect(await readFile(config, "utf8")).toBe(before);
      await run(swap);
      const { roles } = await loadConfig(root);
      expect(roles.worker).toEqual({
        packet: "worker",
        kind: "agy",
        launch_args: ["--dangerously-skip-permissions"],
      });
      expect(roles.reviewer).toMatchObject({
        kind: "codex",
        launch_args: ["--sandbox", "read-only"],
      });
      expect(roles.planner?.kind).toBe("claude");
      const after = await readFile(config, "utf8");
      expect(after).toContain("# Our agents.\r\n");
      expect(after).toContain("# keep this note");
      expect(after.replaceAll("\r\n", "")).not.toContain("\n");
      await run(swap);
      expect(await readFile(config, "utf8")).toBe(after);
      expect(lines.at(-1)).toContain("already assigned");
    });

    it("gives the new worker its directory in the same call", async () => {
      await run({});
      // The directory's path is resolved for the system the test runs on.
      await run({ worker: "claude", separateSessions: true }, process.platform);
      const { worker } = (await loadConfig(root)).roles;
      expect(worker).toMatchObject({
        kind: "claude",
        claude_config_dir: "~/.fenrir/claude-worker",
      });
    });

    it("gives an agent without a terminal the questions for its user", async () => {
      const ask = (options: Parameters<typeof setup>[0]) =>
        setup({ configOnly: true, ...options }, root, io({ probeAgents: all }));
      for (const [dryRun, exitCode] of [
        [false, 1],
        [true, 0],
      ] as const) {
        lines = [];
        expect((await ask({ dryRun })).exitCode).toBe(exitCode);
        const text = lines.join("\n");
        for (const part of [
          "ask them before you use --yes",
          "codex, claude, agy? Default: codex. Option: --worker",
          "--reviewer",
          "--separate-sessions",
          "full access",
        ])
          expect(text).toContain(part);
      }
      // What the options answer already is not asked again.
      lines = [];
      await ask({ worker: "codex", reviewer: "agy", separateSessions: true });
      expect(lines.join("\n")).not.toMatch(/Option:/);
      await expect(readdir(join(root, ".fenrir"))).rejects.toThrow();
    });

    it("warns when the worker's agent also reviews", async () => {
      await run({});
      await run({ worker: "agy", reviewer: "agy" });
      expect(lines.join("\n")).toContain(
        "warn roles: reviewer uses the same agent as the worker",
      );
    });

    it("refuses an agent that is not installed and one role with two agents", async () => {
      const missing = await setup(
        { configOnly: true, yes: true, worker: "claude" },
        root,
        io(),
      );
      expect(missing.exitCode).toBe(1);
      expect(lines.join("\n")).toContain("claude was not found");
      await expect(readdir(join(root, ".fenrir"))).rejects.toThrow();

      await mkdir(join(root, ".fenrir"));
      const shared = [
        "roles:",
        "  worker: { packet: worker, kind: codex }",
        "  other: { packet: reviewer, kind: agy }",
        "plan_partner: other",
        "review: { role: other, max_cycles: 1 }",
        "",
      ].join("\n");
      const config = join(root, ".fenrir/config.yaml");
      await writeFile(config, shared);
      expect(
        (await run({ reviewer: "claude", planner: "codex" })).exitCode,
      ).toBe(1);
      expect(await readFile(config, "utf8")).toBe(shared);
    });
  });

  it("fails without any agent CLI and writes nothing", async () => {
    const result = await setup(
      { configOnly: true, yes: true },
      root,
      io({ probeAgents: async () => [] }),
    );
    expect(result.exitCode).toBe(1);
    expect(lines.some((line) => line.startsWith("fail project:"))).toBe(true);
    await expect(readdir(join(root, ".fenrir"))).rejects.toThrow();
  });

  it("migrates a legacy configuration and its role copies", async () => {
    const legacyRoles = join(root, ".agents/fenrir/roles");
    await mkdir(legacyRoles, { recursive: true });
    await writeFile(join(legacyRoles, "worker.md"), await packet("worker"));
    await writeFile(
      join(legacyRoles, "plan-partner.md"),
      (await packet("plan-partner")).replace(/\n/g, "\r\n"),
    );
    await writeFile(join(legacyRoles, "reviewer.md"), "Our own reviewer.");
    await writeFile(join(root, ".agents/other.yaml"), "kept: true\n");
    await writeFile(
      join(root, ".agents/fenrir.yaml"),
      stringify({
        roles: {
          planner: {
            instructions: ".agents/fenrir/roles/plan-partner.md",
            kind: "agy",
            model: "example-model",
          },
          worker: {
            instructions: ".agents/fenrir/roles/worker.md",
            kind: "codex",
          },
          reviewer: {
            instructions: ".agents/fenrir/roles/reviewer.md",
            kind: "agy",
          },
          second: {
            instructions: ".agents/fenrir/roles/reviewer.md",
            kind: "agy",
          },
        },
        plan_partner: "planner",
        review: { role: "reviewer", max_cycles: 2 },
      }),
    );
    const before = await ignoreFiles();

    expect((await setup({ configOnly: true }, root, io())).exitCode).toBe(1);
    await readFile(join(root, ".agents/fenrir.yaml"));

    expect(
      (await setup({ configOnly: true, yes: true }, root, io())).exitCode,
    ).toBe(0);
    const config = await loadConfig(root);
    expect(config.roles.planner).toMatchObject({
      packet: "plan-partner",
      model: "example-model",
    });
    expect(config.roles.worker).toMatchObject({ packet: "worker" });
    expect(config.roles.reviewer).toMatchObject({
      instructions: ".fenrir/roles/reviewer.md",
    });
    expect(config.roles.second).toEqual(
      expect.objectContaining({ instructions: ".fenrir/roles/reviewer.md" }),
    );
    expect(
      await readFile(join(root, ".fenrir/roles/reviewer.md"), "utf8"),
    ).toBe("Our own reviewer.");
    expect(await readdir(join(root, ".agents"))).toEqual(["other.yaml"]);
    expect(await ignoreFiles()).toEqual(before);
  });

  it("refuses to migrate when a role file is missing, and moves nothing", async () => {
    const legacyRoles = join(root, ".agents/fenrir/roles");
    await mkdir(legacyRoles, { recursive: true });
    await writeFile(join(legacyRoles, "reviewer.md"), "Our own reviewer.");
    await writeFile(
      join(root, ".agents/fenrir.yaml"),
      stringify({
        roles: {
          reviewer: {
            instructions: ".agents/fenrir/roles/reviewer.md",
            kind: "agy",
          },
          custom: {
            instructions: ".agents/fenrir/roles/custom.md",
            kind: "agy",
          },
        },
        plan_partner: "reviewer",
        review: { role: "reviewer", max_cycles: 2 },
      }),
    );
    expect(
      (await setup({ configOnly: true, dryRun: true }, root, io())).exitCode,
    ).toBe(1);
    expect(
      (await setup({ configOnly: true, yes: true }, root, io())).exitCode,
    ).toBe(1);
    expect(lines.join("\n")).toContain("roles.custom.instructions");
    expect(await readFile(join(legacyRoles, "reviewer.md"), "utf8")).toBe(
      "Our own reviewer.",
    );
    await readFile(join(root, ".agents/fenrir.yaml"));
    await expect(readdir(join(root, ".fenrir"))).rejects.toThrow();
  });

  it("writes project-relative role paths whatever form the root takes", async () => {
    await mkdir(join(root, ".agents"), { recursive: true });
    await writeFile(join(root, "mine.md"), "Mine.");
    await writeFile(
      join(root, ".agents/fenrir.yaml"),
      stringify({
        roles: { worker: { instructions: "mine.md", kind: "codex" } },
        plan_partner: "worker",
        review: { role: "worker", max_cycles: 1 },
      }),
    );
    const plan = await planMigration(`${root}${sep}`);
    expect(parse(plan.configText).roles.worker.instructions).toBe(
      ".fenrir/roles/mine.md",
    );
  });

  it("refuses to choose between two configuration files", async () => {
    await mkdir(join(root, ".agents"));
    await mkdir(join(root, ".fenrir"));
    await writeFile(join(root, ".agents/fenrir.yaml"), "roles: {}\n");
    await writeFile(join(root, ".fenrir/config.yaml"), "roles: {}\n");
    expect(
      (await setup({ configOnly: true, yes: true }, root, io())).exitCode,
    ).toBe(1);
    expect(lines.join("\n")).toContain("Both .fenrir/config.yaml");
  });

  it("skips the project step outside a Git checkout", async () => {
    const outside = join(home, "plain");
    await mkdir(outside);
    expect((await setup({ configOnly: true }, outside, io())).exitCode).toBe(0);
    expect(lines).toEqual([
      "warn project: not in a Git checkout, so no project was set up. Run fenrir setup again in your project.",
    ]);
  });
});

describe("draftConfig", () => {
  const roles = (probes: AgentProbe[], platform: NodeJS.Platform = "linux") => {
    const text = draftConfig({ probes, platform });
    const config = configSchema.parse(parse(text));
    for (const [name, role] of Object.entries(config.roles))
      if (name === "worker")
        expect(role.launch_args).toEqual([
          role.kind === "codex"
            ? "--dangerously-bypass-approvals-and-sandbox"
            : "--dangerously-skip-permissions",
        ]);
      else expect(role.launch_args.join(" ")).not.toMatch(BYPASS);
    return Object.fromEntries(
      Object.entries(config.roles).map(([name, role]) => [name, role.kind]),
    );
  };

  it("puts a second vendor on planning and review when there is one", () => {
    expect(roles([probe("claude"), probe("codex"), probe("agy")])).toEqual({
      planner: "agy",
      worker: "codex",
      reviewer: "agy",
    });
    expect(roles([probe("claude"), probe("agy")])).toEqual({
      planner: "agy",
      worker: "claude",
      reviewer: "agy",
    });
    expect(
      roles([probe("codex"), probe("agy", "failed"), probe("claude")]),
    ).toEqual({ planner: "claude", worker: "codex", reviewer: "claude" });
    expect(roles([probe("agy")])).toEqual({
      planner: "agy",
      worker: "agy",
      reviewer: "agy",
    });
  });

  it("gives only the worker full access, and says so", () => {
    const linux = configSchema.parse(
      parse(draftConfig({ probes: [probe("codex")], platform: "linux" })),
    );
    expect(linux.roles.worker?.launch_args).toEqual([
      "--dangerously-bypass-approvals-and-sandbox",
    ]);
    expect(linux.roles.reviewer?.launch_args).toEqual([
      "--sandbox",
      "read-only",
    ]);
    const text = draftConfig({ probes: [probe("codex")], platform: "win32" });
    expect(text).toContain("The worker has full access");
    const win = configSchema.parse(parse(text));
    expect(win.roles.worker?.launch_args).toEqual([
      "--dangerously-bypass-approvals-and-sandbox",
    ]);
    expect(win.roles.reviewer?.launch_args).toEqual([
      "--sandbox",
      "read-only",
      "-c",
      'windows.sandbox="unelevated"',
    ]);
  });

  it("names the supported CLIs when none is installed", () => {
    expect(() => draftConfig({ probes: [], platform: "linux" })).toThrow(
      /claude, codex or agy/,
    );
  });
});

describe("packaging", () => {
  it("stages the same skills as SKILL_ENTRIES", async () => {
    const script = await readFile(
      join(import.meta.dirname, "..", "scripts", "stage-skills.mjs"),
      "utf8",
    );
    const staged = [
      ...script.matchAll(/\[join\(root, "skills", "([^"]+)"\), "([^"]+)"\]/g),
    ].map((match) => ({ source: `skills/${match[1]}`, name: match[2] }));
    expect(
      staged,
      "Update scripts/stage-skills.mjs with SKILL_ENTRIES.",
    ).toEqual(SKILL_ENTRIES);
  });
});
