import { execFile } from "node:child_process";
import {
  chmod,
  copyFile,
  cp,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { stringify } from "yaml";
import {
  type DoctorReport,
  doctor,
  formatDoctor,
} from "../src/commands/doctor.js";
import { bundledSkillDir } from "../src/skills/paths.js";
import { type CliResult, cli as runCli } from "./helpers/cli.js";
import { createRepoTemplate, type RepoTemplate } from "./helpers/git-repo.js";
import { scriptName, windows, withPath } from "./helpers/platform.js";

const execute = promisify(execFile);
const fixture = fileURLToPath(
  new URL("./fixtures/fake-doctor.cjs", import.meta.url),
);
const kinds = ["claude", "codex", "agy"] as const;

describe("doctor with non-billing fake executables", () => {
  let root: string;
  let calls: string;
  let bin: string;
  let template: RepoTemplate;

  beforeAll(async () => {
    template = await createRepoTemplate({
      files: { "worker.md": "Worker instructions." },
      remote: "https://github.com/acme/garden.git",
    });
  });

  beforeEach(async () => {
    root = await template.copy("fenrir-doctor");
    calls = join(root, "calls.jsonl");
    bin = join(root, "bin with spaces");
    await mkdir(bin);
    await mkdir(join(root, ".fenrir"));
    for (const name of [...kinds, "gh"]) {
      const command = join(
        bin,
        scriptName(name === "gh" ? name : `${name} wrapper; literal`),
      );
      await copyFile(fixture, command);
      await chmod(command, 0o755);
    }
    await configure();
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await chmod(join(root, ".worktree"), 0o755).catch(() => {});
    await rm(root, { recursive: true, force: true });
  });

  afterAll(async () => template.dispose());

  async function configure(overrides: Record<string, unknown> = {}) {
    await writeFile(
      join(root, ".fenrir/config.yaml"),
      stringify({
        roles: Object.fromEntries(
          kinds.map((kind) => [kind, { kind, instructions: "worker.md" }]),
        ),
        plan_partner: "agy",
        review: { role: "codex", max_cycles: 2 },
        agents: Object.fromEntries(
          kinds.map((kind) => [
            kind,
            {
              command: `./bin with spaces/${scriptName(`${kind} wrapper; literal`)}`,
            },
          ]),
        ),
        ...overrides,
      }),
    );
  }

  async function cliProcess(
    json = true,
    scenario: Record<string, unknown> = {},
    cwd = root,
  ) {
    return runCli(
      ["doctor", ...(json ? ["--json"] : [])],
      cwd,
      doctorEnv(scenario),
    );
  }

  function doctorEnv(scenario: Record<string, unknown>): NodeJS.ProcessEnv {
    // Never the host's ~/.agents/skills.
    return withPath(bin, {
      FENRIR_SKILLS_DIR: join(root, ".skills-home"),
      CODEX_HOME: join(root, ".codex-home"),
      FENRIR_DOCTOR_CALLS: calls,
      FENRIR_DOCTOR_SCENARIO: JSON.stringify(scenario),
    });
  }

  async function recordedCalls() {
    return (await readFile(calls, "utf8"))
      .trim()
      .split("\n")
      .map(
        (line) =>
          JSON.parse(line) as { kind: string; args: string[]; cwd: string },
      );
  }

  async function doctorDirect(
    scenario: Record<string, unknown> = {},
    cwd = root,
  ): Promise<DoctorReport> {
    const env = doctorEnv(scenario);
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    return doctor(cwd);
  }

  function report(result: CliResult): DoctorReport {
    expect(result.stderr).toBe("");
    return JSON.parse(result.stdout) as DoctorReport;
  }

  function check(data: DoctorReport, name: string) {
    const found = data.checks.find((entry) => entry.name === name);
    expect(found, `Expected diagnostic ${name}`).toBeDefined();
    return found as DoctorReport["checks"][number];
  }

  it("reports prerequisites and only invokes whitelisted free probes, with no credential output", async () => {
    const before = await readdir(root);
    const result = await cliProcess();
    const data = report(result);
    expect(result.code).toBe(0);
    expect(data.ok).toBe(true);
    for (const name of [
      "config",
      "git",
      "worktree",
      "github.repo",
      "gh.auth",
      ...kinds.map((kind) => `${kind}.binary`),
      ...kinds.map((kind) => `${kind}.version`),
      "claude.auth",
      "codex.auth",
    ]) {
      expect(check(data, name).status).toBe("ok");
    }
    expect(check(data, "agy.auth")).toMatchObject({
      status: "warn",
      message: expect.stringContaining("not checked"),
    });
    expect(result.stdout).not.toContain("private-");
    expect(await recordedCalls()).toEqual([
      { kind: "claude", args: ["--version"], cwd: root },
      { kind: "claude", args: ["auth", "status"], cwd: root },
      { kind: "codex", args: ["--version"], cwd: root },
      { kind: "codex", args: ["login", "status"], cwd: root },
      { kind: "agy", args: ["--version"], cwd: root },
      { kind: "gh", args: ["auth", "status"], cwd: root },
    ]);
    expect(
      (await readdir(root)).filter((name) => !before.includes(name)),
    ).toEqual(["calls.jsonl"]);
  });

  it("reports built-in packets, shadowing role files and the legacy config path", async () => {
    const packet = (name: string) =>
      readFile(join(bundledSkillDir("fenrir"), "roles", `${name}.md`), "utf8");
    await mkdir(join(root, ".fenrir/roles"), { recursive: true });
    await writeFile(
      join(root, ".fenrir/roles/worker.md"),
      await packet("worker"),
    );
    await writeFile(
      join(root, ".fenrir/roles/reviewer.md"),
      "Edited reviewer.",
    );
    await configure({
      roles: {
        claude: { kind: "claude", packet: "worker" },
        codex: { kind: "codex", instructions: ".fenrir/roles/worker.md" },
        agy: { kind: "agy", instructions: ".fenrir/roles/reviewer.md" },
      },
    });
    const initial = await doctorDirect();
    const check = (name: string) =>
      initial.checks.find((item) => item.name === name);
    expect(check("config")).toMatchObject({ status: "ok" });
    expect(check("role.claude")).toMatchObject({
      status: "ok",
      message: "Built-in worker packet.",
    });
    expect(check("role.codex")?.status).toBe("ok");
    const shadowing = check("role.agy");
    expect(shadowing?.status).toBe("warn");
    expect(shadowing?.message).toContain(
      "differs from the built-in reviewer packet",
    );

    await mkdir(join(root, ".agents"), { recursive: true });
    await rename(
      join(root, ".fenrir/config.yaml"),
      join(root, ".agents/fenrir.yaml"),
    );
    const legacy = (await doctorDirect()).checks.find(
      (item) => item.name === "config",
    );
    expect(legacy?.status).toBe("warn");
    expect(legacy?.message).toContain("Run fenrir setup");
  });

  it("reports installed skills that are missing or differ from the bundled ones", async () => {
    const skills = join(root, ".skills-home");
    await cp(bundledSkillDir("fenrir"), join(skills, "fenrir"), {
      recursive: true,
    });
    const report = await doctorDirect();
    const check = (name: string) =>
      report.checks.find((item) => item.name === name);
    expect(check("skills.fenrir")?.status).toBe("ok");
    expect(check("skills.dev-sop")).toMatchObject({ status: "warn" });
    expect(check("skills.dev-sop")?.message).toContain("run fenrir setup");

    await writeFile(join(skills, "fenrir", "SKILL.md"), "edited");
    const after = await doctorDirect();
    expect(
      after.checks.find((item) => item.name === "skills.fenrir"),
    ).toMatchObject({ status: "warn" });
  });

  it("checks the sandbox of codex roles on Windows only", async () => {
    const sandbox = (await doctorDirect()).checks.filter((entry) =>
      entry.name.startsWith("sandbox."),
    );
    expect(sandbox).toEqual(
      windows
        ? [
            {
              name: "sandbox.codex",
              status: "warn",
              message: expect.stringContaining("do not choose"),
            },
          ]
        : [],
    );
  });

  it("does not check gh without a GitHub remote", async () => {
    await execute("git", ["remote", "remove", "origin"], {
      cwd: root,
      windowsHide: true,
    });
    const data = await doctorDirect();
    expect(check(data, "github.repo")).toMatchObject({
      status: "warn",
      message: expect.stringContaining("No GitHub remote"),
    });
    expect(check(data, "gh.auth")).toMatchObject({
      status: "warn",
      message: expect.stringContaining("not checked"),
    });
    expect((await recordedCalls()).map((call) => call.kind)).not.toContain(
      "gh",
    );
  });

  it.each(["1.5.15", "1.5.18", "1.5.23"])(
    "accepts every exact agy pin (%s)",
    async (version) => {
      const data = await doctorDirect({ versions: { agy: version } });
      expect(check(data, "agy.version").status).toBe("ok");
      expect(data.ok).toBe(true);
    },
  );

  it("warns on all version drift, including prereleases, without failing", async () => {
    const data = await doctorDirect({
      versions: { claude: "9.0.0", codex: "0.171.0-beta.1", agy: "1.5.16" },
    });
    expect(data.ok).toBe(true);
    for (const kind of kinds) {
      expect(check(data, `${kind}.version`)).toMatchObject({
        status: "warn",
        message: expect.stringContaining("version drift"),
      });
    }
  });

  it.each(["claude", "codex", "gh"])(
    "fails on %s auth errors and suppresses probe output",
    async (kind) => {
      if (kind !== "codex") {
        const data = await doctorDirect({ failedAuth: kind });
        expect(data.ok).toBe(false);
        expect(check(data, `${kind}.auth`).status).toBe("fail");
        expect(check(data, `${kind}.auth`).message).toContain("login");
        expect(formatDoctor(data, true)).not.toContain("private-");
        expect(check(data, "config").status).toBe("ok");
        return;
      }
      const result = await cliProcess(true, { failedAuth: kind });
      const data = report(result);
      expect(result.code).toBe(1);
      expect(data.ok).toBe(false);
      expect(check(data, `${kind}.auth`).status).toBe("fail");
      expect(check(data, `${kind}.auth`).message).toContain("login");
      expect(result.stdout).not.toContain("private-");
      expect(check(data, "config").status).toBe("ok");
    },
  );

  // Windows has no execute bit, so "non-executable" only exists on POSIX.
  it.each(
    windows
      ? ["missing", "failed", "malformed"]
      : ["missing", "non-executable", "failed", "malformed"],
  )("reports a %s binary and skips its auth probe", async (mode) => {
    const command = join(bin, scriptName("codex wrapper; literal"));
    if (mode === "missing") await rm(command);
    if (mode === "non-executable") await chmod(command, 0o644);
    const data = await doctorDirect({
      ...(mode === "failed" ? { brokenVersion: "codex" } : {}),
      ...(mode === "malformed" ? { malformedVersion: "codex" } : {}),
    });
    expect(data.ok).toBe(false);
    expect(check(data, "codex.binary").status).toBe("fail");
    expect(check(data, "codex.binary").message).toContain(
      "agents.codex.command",
    );
    expect(check(data, "codex.auth").message).toContain("not checked");
    expect(check(data, "codex.version").message).toContain("not checked");
    expect(check(data, "gh.auth").status).toBe("ok");
    expect(
      (await recordedCalls()).filter(
        (call) => call.kind === "codex" && call.args[0] !== "--version",
      ),
    ).toEqual([]);
  });

  it("checks only role kinds, once per kind, despite default agents entries", async () => {
    await configure({
      roles: {
        worker: { kind: "codex", instructions: "worker.md" },
        reviewer: { kind: "codex", instructions: "worker.md" },
      },
      plan_partner: "worker",
      review: { role: "reviewer", max_cycles: 1 },
      agents: {
        codex: { command: join(bin, scriptName("codex wrapper; literal")) },
      },
    });
    const data = await doctorDirect();
    expect(data.ok).toBe(true);
    expect(
      data.checks.filter((entry) => entry.name.endsWith(".binary")),
    ).toHaveLength(1);
    expect((await recordedCalls()).map((call) => call.kind)).toEqual([
      "codex",
      "codex",
      "gh",
    ]);
  });

  it("finds skill files and SKILL.md directories and falls back for missing or invalid sources", async () => {
    await mkdir(join(root, "skills/present"), { recursive: true });
    await mkdir(join(root, "skills/empty"));
    await writeFile(join(root, "skills/present/SKILL.md"), "Skill rules.");
    await writeFile(join(root, "skills/direct.md"), "Skill rules.");
    const sources = [
      "skills/present",
      "skills/direct.md",
      "skills/absent",
      "skills/empty",
      "../outside",
    ];
    await configure({
      skills: {
        optional: sources.map((source, index) => ({
          name: `helper${index}`,
          source,
          fallback: "Use built-in task cards.\nContinue with defaults.",
        })),
      },
    });
    const data = await doctorDirect();
    expect(data.ok).toBe(true);
    sources.forEach((_source, index) => {
      const entry = check(data, `skill.helper${index}`);
      expect(entry.status).toBe(index < 2 ? "ok" : "warn");
      if (index >= 2) {
        expect(entry.message).toContain("using built-in fallback");
        expect(entry.message).toContain(
          "Use built-in task cards. Continue with defaults.",
        );
      }
    });
  });

  it.each(["missing", "invalid"])(
    "reports %s config while still checking Git and gh",
    async (mode) => {
      const file = join(root, ".fenrir/config.yaml");
      if (mode === "missing") await rm(file);
      else await writeFile(file, "roles: [");
      const data = await doctorDirect();
      expect(data.ok).toBe(false);
      expect(check(data, "config").status).toBe("fail");
      expect(check(data, "config").message).toContain(file);
      expect(check(data, "gh.auth").status).toBe("ok");
      expect(check(data, "git").status).toBe("ok");
      expect((await recordedCalls()).map((call) => call.kind)).toEqual(["gh"]);
    },
  );

  it("reports a non-repository without throwing away the other checks", async () => {
    await rm(join(root, ".git"), { recursive: true });
    const data = await doctorDirect();
    expect(data.ok).toBe(false);
    expect(check(data, "git").status).toBe("fail");
    expect(check(data, "worktree").message).toContain("not checked");
    expect(check(data, "config").status).toBe("ok");
    // Without a repository there is no GitHub remote, so gh is not checked.
    expect(check(data, "github.repo").status).toBe("warn");
    expect(check(data, "gh.auth").message).toContain("not checked");
  });

  it("fails if the worktree root is a file", async () => {
    await writeFile(join(root, ".worktree"), "");
    const data = await doctorDirect();
    expect(data.ok).toBe(false);
    expect(check(data, "worktree").status).toBe("fail");
  });

  // Creating symlinks on Windows needs admin rights or developer mode.
  it.skipIf(windows)(
    "fails if the worktree root is a dangling symlink",
    async () => {
      await symlink(join(root, "missing-directory"), join(root, ".worktree"));
      const data = await doctorDirect();
      expect(data.ok).toBe(false);
      expect(check(data, "worktree").status).toBe("fail");
    },
  );

  // Windows ignores directory mode bits, so it cannot express "not writable".
  it.skipIf(windows || process.getuid?.() === 0)(
    "fails if the worktree root is not writable",
    async () => {
      await mkdir(join(root, ".worktree"), { mode: 0o555 });
      const data = await doctorDirect();
      expect(data.ok).toBe(false);
      expect(check(data, "worktree").status).toBe("fail");
    },
  );

  it("fails when role instructions are absent or outside the project", async () => {
    await configure({
      roles: {
        worker: { kind: "codex", instructions: "absent.md" },
        reviewer: { kind: "codex", instructions: "../outside.md" },
      },
      plan_partner: "worker",
      review: { role: "reviewer", max_cycles: 1 },
    });
    const data = await doctorDirect();
    expect(data.ok).toBe(false);
    expect(check(data, "role.worker").status).toBe("fail");
    expect(check(data, "role.reviewer").status).toBe("fail");
  });

  it("uses main-checkout configuration from a linked worktree and its subdirectory", async () => {
    await execute(
      "git",
      [
        "-c",
        "user.name=Test User",
        "-c",
        "user.email=test@example.com",
        "commit",
        "--allow-empty",
        "-m",
        "test: initial commit",
      ],
      { cwd: root, windowsHide: true },
    );
    const worktree = join(root, ".worktree/feat/example");
    await execute("git", ["worktree", "add", "-b", "feat/example", worktree], {
      cwd: root,
      windowsHide: true,
    });
    const nested = join(worktree, "nested");
    await mkdir(nested);
    const data = await doctorDirect({}, nested);
    expect(data.ok).toBe(true);
    expect(check(data, "config").status).toBe("ok");
    expect(
      (await recordedCalls())
        .filter((call) => call.args[0] !== "--version")
        .every((call) => call.cwd === root),
    ).toBe(true);
  });

  it("prints exactly one text line per check, with actionable failures and warnings", async () => {
    await writeFile(join(root, ".fenrir/config.yaml"), "roles: [\n");
    const result = await cliProcess(false, { failedAuth: "gh" });
    expect(result.code).toBe(1);
    expect(result.stderr).toBe("");
    const lines = result.stdout.trim().split("\n");
    // config, git, worktree, skills.dev-sop, skills.fenrir, github.repo, gh.auth
    expect(lines).toHaveLength(7);
    expect(lines.every((line) => /^(ok|warn|fail) [^:]+: .+$/.test(line))).toBe(
      true,
    );
    expect(result.stdout).toContain("Fix the YAML syntax");
    expect(result.stdout).toContain("gh auth login");
  });

  it("keeps text warnings on one line and exits successfully", async () => {
    await configure({
      skills: {
        optional: [
          {
            name: "helper\ncontinued",
            source: "skills/missing",
            fallback: "Use built-in instructions.\nContinue the task.",
          },
        ],
      },
    });
    const result = await cliProcess(false, { versions: { codex: "9.0.0" } });
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain("warn codex.version: version drift");
    expect(result.stdout).toContain("warn agy.auth: not checked");
    expect(result.stdout).toContain(
      "warn skill.helper continued: using built-in fallback: Use built-in instructions. Continue the task.",
    );
    expect(
      result.stdout
        .trim()
        .split("\n")
        .every((line) => /^(ok|warn|fail) [^:]+: .+$/.test(line)),
    ).toBe(true);
  });
});
