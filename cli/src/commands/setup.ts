import {
  access,
  cp,
  lstat,
  mkdir,
  readFile,
  realpath,
  rm,
  symlink,
} from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { stdin, stdout } from "node:process";
import { createInterface } from "node:readline/promises";
import { type AgentProbe, probeAgents } from "../adapters/probe.js";
import {
  CONFIG_PATH,
  configExists,
  LEGACY_CONFIG_PATH,
  loadConfigWithMeta,
} from "../config/index.js";
import { samePath } from "../run/paths.js";
import { atomicWrite, projectPaths, readReplaced } from "../run/store.js";
import { draftConfig, draftHost } from "../setup/draft.js";
import { applyMigration, planMigration } from "../setup/migrate.js";
import {
  checkInstalledSkills,
  copySkill,
  replaceSkill,
  skillDirs,
} from "../skills/install.js";
import { SKILL_ENTRIES } from "../skills/paths.js";

export interface SetupOptions {
  yes?: boolean;
  dryRun?: boolean;
  skillsOnly?: boolean;
  configOnly?: boolean;
  /** Also draft a managed host section. */
  host?: boolean;
}

export interface SetupIO {
  isTTY: boolean;
  confirm(question: string): Promise<boolean>;
  out(line: string): void;
  home: string;
  skillsDir: string;
  claudeSkillsDir: string;
  platform: NodeJS.Platform;
  probeAgents(cwd: string): Promise<AgentProbe[]>;
}

/** What to do with one change that needs the user's consent. */
type Decision = "apply" | "preview" | "declined" | "blocked";

const LINK_FALLBACK_CODES = new Set(["EPERM", "ENOTSUP", "EINVAL"]);
const LOCKFILES = [
  ["pnpm-lock.yaml", "pnpm"],
  ["package-lock.json", "npm"],
  ["yarn.lock", "yarn"],
  ["bun.lockb", "bun"],
  ["bun.lock", "bun"],
] as const;

async function ask(question: string): Promise<boolean> {
  // Created per question and closed, so an open stdin never keeps the process alive.
  const prompt = createInterface({ input: stdin, output: stdout });
  try {
    return (
      (await prompt.question(`${question} [y/N] `)).trim().toLowerCase() === "y"
    );
  } finally {
    prompt.close();
  }
}

function defaults(): SetupIO {
  const home = homedir();
  return {
    isTTY: Boolean(stdin.isTTY && stdout.isTTY),
    confirm: ask,
    out: (line) => console.log(line),
    home,
    ...skillDirs(process.env, home),
    platform: process.platform,
    probeAgents,
  };
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function lstatOrNull(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

function indent(text: string, prefix = "    "): string {
  return text
    .trimEnd()
    .split("\n")
    .map((line) => `${prefix}${line}`)
    .join("\n");
}

class Setup {
  /** Set when a check failed or a change needed consent that could not be asked for. */
  private blocked = false;
  /** Set when a change needed consent but there was no terminal and no --yes. */
  needsConsent = false;
  private probes: Promise<AgentProbe[]> | undefined;

  constructor(
    private readonly options: SetupOptions,
    private readonly io: SetupIO,
  ) {}

  get exitCode(): 0 | 1 {
    return this.blocked ? 1 : 0;
  }

  fail(name: string, message: string): void {
    this.io.out(`fail ${name}: ${message}`);
    this.blocked = true;
  }

  agents(cwd: string): Promise<AgentProbe[]> {
    this.probes ??= this.io.probeAgents(cwd).catch(() => []);
    return this.probes;
  }

  async decide(question: string): Promise<Decision> {
    if (this.options.dryRun) return "preview";
    if (this.options.yes) return "apply";
    if (!this.io.isTTY) {
      this.blocked = true;
      this.needsConsent = true;
      return "blocked";
    }
    return (await this.io.confirm(question)) ? "apply" : "declined";
  }

  report(name: string, decision: Decision): void {
    if (decision === "declined")
      this.io.out(`warn ${name}: declined; left unchanged`);
    if (decision === "blocked")
      this.io.out(`warn ${name}: needs confirmation; left unchanged`);
  }

  async skills(): Promise<void> {
    const { io, options } = this;
    for (const skill of await checkInstalledSkills(io.skillsDir)) {
      const name = `skill.${skill.name}`;
      if (skill.state === "ok") {
        io.out(`ok ${name}: ${skill.dir} is current.`);
        continue;
      }
      if (skill.state === "missing") {
        io.out(`plan ${name}: install to ${skill.dir}`);
        if (options.dryRun) continue;
        await mkdir(io.skillsDir, { recursive: true });
        await copySkill(skill.name, skill.dir);
        io.out(`ok ${name}: installed.`);
        continue;
      }
      io.out(`plan ${name}: ${skill.dir} differs from the bundled skill`);
      for (const key of ["added", "removed", "changed"] as const) {
        const paths = skill.diff?.[key] ?? [];
        if (paths.length)
          io.out(
            `  ${key}: ${paths.slice(0, 20).join(", ")}${paths.length > 20 ? ", …" : ""}`,
          );
      }
      const decision = await this.decide(
        `Replace ${skill.dir} with the bundled skill?`,
      );
      this.report(name, decision);
      if (decision !== "apply") continue;
      await replaceSkill(skill.name, skill.dir);
      io.out(`ok ${name}: updated.`);
    }
  }

  async link(name: string, target: string, path: string): Promise<void> {
    try {
      await symlink(
        target,
        path,
        this.io.platform === "win32" ? "junction" : "dir",
      );
      this.io.out(`ok ${name}: linked to ${target}.`);
    } catch (error) {
      if (!LINK_FALLBACK_CODES.has((error as NodeJS.ErrnoException).code ?? ""))
        throw error;
      await cp(target, path, { recursive: true });
      this.io.out(
        `warn ${name}: copied, because a link could not be created; rerun fenrir setup after upgrades.`,
      );
    }
  }

  async claude(cwd: string): Promise<void> {
    const { io, options } = this;
    const hasClaude =
      (await exists(join(io.home, ".claude"))) ||
      (await this.agents(cwd)).some(
        (agent) => agent.kind === "claude" && agent.version,
      );
    if (!hasClaude) return;
    for (const { name: skill } of SKILL_ENTRIES) {
      const name = `claude.${skill}`;
      const target = join(io.skillsDir, skill);
      const path = join(io.claudeSkillsDir, skill);
      if (!options.dryRun && !(await exists(target))) {
        io.out(`warn ${name}: ${target} is not installed; no link created.`);
        continue;
      }
      const entry = await lstatOrNull(path);
      // The Claude Code path may already reach the shared copy through a linked
      // parent (~/.claude/skills -> ~/.agents/skills), or both settings may name one
      // directory. Then the "directory" there is the shared copy itself: never touch it.
      if (entry && !entry.isSymbolicLink()) {
        const [here, shared] = await Promise.all([
          realpath(path).catch(() => path),
          realpath(target).catch(() => target),
        ]);
        if (samePath(here, shared)) {
          io.out(`ok ${name}: ${path} is the shared copy.`);
          continue;
        }
      }
      // A link whose target is gone counts as missing. (On Windows `access`
      // succeeds on a dangling junction, so resolve the link instead.)
      const linked = entry?.isSymbolicLink()
        ? await realpath(path).catch(() => null)
        : null;
      if (!entry || (entry.isSymbolicLink() && !linked)) {
        io.out(`plan ${name}: link ${path} to ${target}`);
        if (options.dryRun) continue;
        await mkdir(io.claudeSkillsDir, { recursive: true });
        if (entry) await rm(path, { force: true });
        await this.link(name, target, path);
        continue;
      }
      if (entry.isSymbolicLink()) {
        const wanted = await realpath(target).catch(() => target);
        if (linked && samePath(linked, wanted))
          io.out(`ok ${name}: ${path} links to the shared copy.`);
        else io.out(`warn ${name}: ${path} links elsewhere; left unchanged.`);
        continue;
      }
      io.out(
        `plan ${name}: replace the directory ${path} with a link to ${target}`,
      );
      const decision = await this.decide(
        `Replace ${path} with a link to ${target}?`,
      );
      this.report(name, decision);
      if (decision !== "apply") continue;
      await rm(path, { recursive: true, force: true });
      await this.link(name, target, path);
    }
  }

  async project(cwd: string): Promise<void> {
    let root: string;
    try {
      root = (await projectPaths(cwd)).root;
    } catch {
      this.io.out("ok project: not in a Git checkout; skipped.");
      return;
    }
    let current: boolean;
    let legacy: boolean;
    try {
      [current, legacy] = await Promise.all([
        configExists(join(root, CONFIG_PATH)),
        configExists(join(root, LEGACY_CONFIG_PATH)),
      ]);
    } catch (error) {
      this.fail(
        "project",
        error instanceof Error ? error.message : String(error),
      );
      return;
    }
    if (current && legacy) {
      this.fail(
        "project",
        `Both ${CONFIG_PATH} and ${LEGACY_CONFIG_PATH} exist. Keep ${CONFIG_PATH} and delete ${LEGACY_CONFIG_PATH}.`,
      );
      return;
    }
    if (current) {
      try {
        await loadConfigWithMeta(root);
        this.io.out(`ok project: ${CONFIG_PATH} is valid.`);
      } catch (error) {
        this.fail(
          "project",
          error instanceof Error ? error.message : String(error),
        );
      }
      return;
    }
    if (legacy) await this.migrate(root);
    else await this.draft(root);
  }

  /** Appends a managed host section; the rest of the file stays as written. */
  async host(cwd: string): Promise<void> {
    let root: string;
    let loaded: Awaited<ReturnType<typeof loadConfigWithMeta>>;
    try {
      root = (await projectPaths(cwd)).root;
      loaded = await loadConfigWithMeta(root);
    } catch (error) {
      // A dry run or a declined draft leaves no file to add to.
      this.io.out(
        `warn host: not added: ${error instanceof Error ? error.message : String(error)}`,
      );
      return;
    }
    if (loaded.config.host) {
      this.io.out("ok host: the configuration already has a host section.");
      return;
    }
    const section = draftHost(loaded.config.verification);
    if (Object.keys(loaded.config.verification).length === 0)
      this.io.out(
        "warn host: no verification commands are configured, so the host may not run any tests. Allow them in host.launch_args.",
      );
    this.io.out(`plan host: add to ${CONFIG_PATH}`);
    this.io.out(indent(section));
    const decision = await this.decide("Add this managed host section?");
    this.report("host", decision);
    if (decision !== "apply") return;
    const text = await readReplaced(loaded.path);
    await atomicWrite(loaded.path, `${text.trimEnd()}\n\n${section}`);
    await loadConfigWithMeta(root);
    this.io.out("ok host: added.");
  }

  async migrate(root: string): Promise<void> {
    let plan: Awaited<ReturnType<typeof planMigration>>;
    try {
      plan = await planMigration(root);
    } catch (error) {
      this.fail(
        "project",
        `Cannot migrate ${LEGACY_CONFIG_PATH}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return;
    }
    this.io.out(
      `plan project: move ${LEGACY_CONFIG_PATH} to ${CONFIG_PATH} (YAML comments may not all survive)`,
    );
    this.io.out(indent(plan.configText));
    for (const move of plan.moves)
      this.io.out(`  move: ${move.from} -> ${move.to}`);
    for (const path of plan.deletes) this.io.out(`  delete: ${path}`);
    const decision = await this.decide("Apply this migration?");
    this.report("project", decision);
    if (decision !== "apply") return;
    await applyMigration(root, plan);
    this.io.out(`ok project: migrated to ${CONFIG_PATH}.`);
  }

  async draft(root: string): Promise<void> {
    const probes = await this.agents(root);
    for (const agent of probes)
      this.io.out(
        `ok agent.${agent.kind}: ${agent.version ? `${agent.version}, auth ${agent.auth}` : "not found"}`,
      );
    let packageJson: { scripts?: Record<string, string> } | undefined;
    try {
      packageJson = JSON.parse(
        await readFile(join(root, "package.json"), "utf8"),
      );
    } catch {
      packageJson = undefined;
    }
    let packageManager: (typeof LOCKFILES)[number][1] = "npm";
    for (const [file, manager] of LOCKFILES)
      if (await exists(join(root, file))) {
        packageManager = manager;
        break;
      }
    let draft: string;
    try {
      draft = draftConfig({
        probes,
        platform: this.io.platform,
        packageManager,
        ...(packageJson ? { packageJson } : {}),
      });
    } catch (error) {
      this.fail(
        "project",
        error instanceof Error ? error.message : String(error),
      );
      return;
    }
    this.io.out(`plan project: write ${CONFIG_PATH}`);
    this.io.out(indent(draft));
    const decision = await this.decide(`Write ${CONFIG_PATH}?`);
    this.report("project", decision);
    if (decision !== "apply") return;
    await mkdir(join(root, ".fenrir"), { recursive: true });
    await atomicWrite(join(root, CONFIG_PATH), draft);
    this.io.out(`ok project: wrote ${CONFIG_PATH}.`);
  }
}

export async function setup(
  options: SetupOptions,
  cwd = process.cwd(),
  injected: Partial<SetupIO> = {},
): Promise<{ exitCode: 0 | 1 }> {
  const io: SetupIO = { ...defaults(), ...injected };
  if (options.skillsOnly && options.configOnly) {
    io.out("fail setup: use --skills-only or --config-only, not both.");
    return { exitCode: 1 };
  }
  const run = new Setup(options, io);
  if (!options.configOnly) {
    await run.skills();
    await run.claude(cwd);
  }
  if (!options.skillsOnly) {
    await run.project(cwd);
    if (options.host) await run.host(cwd);
  }
  if (run.needsConsent)
    io.out("Rerun with --yes to apply, or --dry-run to preview.");
  return { exitCode: run.exitCode };
}
