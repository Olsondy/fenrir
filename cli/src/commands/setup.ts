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
  type AgentKind,
  CONFIG_PATH,
  configExists,
  HOME_FIELDS,
  LEGACY_CONFIG_PATH,
  loadConfigWithMeta,
  resolveHomePath,
  roleHome,
  setRoleHome,
} from "../config/index.js";
import { samePath } from "../run/paths.js";
import { atomicWrite, projectPaths, readReplaced } from "../run/store.js";
import { type Assignment, assignRoles } from "../setup/assign.js";
import {
  draftConfig,
  draftHost,
  draftReviewer,
  draftWorker,
} from "../setup/draft.js";
import { applyMigration, planMigration } from "../setup/migrate.js";
import {
  type HomeKind,
  loginCommand,
  ownDirectory,
  prepareWorkerHome,
  workerHome,
} from "../setup/worker-home.js";
import {
  checkInstalledSkills,
  copySkill,
  replaceSkill,
  skillDirs,
} from "../skills/install.js";
import { SKILL_ENTRIES } from "../skills/paths.js";

export interface SetupOptions extends Assignment {
  yes?: boolean;
  dryRun?: boolean;
  skillsOnly?: boolean;
  configOnly?: boolean;
  /** Also draft a managed host section. */
  host?: boolean;
  /** Give the worker its own directory for sessions, settings and login. */
  separateSessions?: boolean;
}

export interface SetupIO {
  isTTY: boolean;
  confirm(question: string): Promise<boolean>;
  choose(
    question: string,
    options: readonly AgentKind[],
    preset: AgentKind,
  ): Promise<AgentKind>;
  out(line: string): void;
  home: string;
  skillsDir: string;
  claudeSkillsDir: string;
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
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

async function askAgent(
  question: string,
  options: readonly AgentKind[],
  preset: AgentKind,
): Promise<AgentKind> {
  const prompt = createInterface({ input: stdin, output: stdout });
  try {
    for (;;) {
      const answer = (
        await prompt.question(`${question} ${options.join(" / ")} [${preset}] `)
      )
        .trim()
        .toLowerCase();
      if (answer === "") return preset;
      const chosen = options.find((option) => option === answer);
      if (chosen) return chosen;
    }
  } finally {
    prompt.close();
  }
}

function defaults(): SetupIO {
  const home = homedir();
  return {
    isTTY: Boolean(stdin.isTTY && stdout.isTTY),
    confirm: ask,
    choose: askAgent,
    out: (line) => console.log(line),
    home,
    ...skillDirs(process.env, home),
    platform: process.platform,
    env: process.env,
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

function installedKinds(probes: AgentProbe[]): AgentKind[] {
  return (["codex", "claude", "agy"] as const).filter((kind) =>
    probes.some((probe) => probe.kind === kind && probe.version),
  );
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
      this.io.out(
        "warn project: not in a Git checkout, so no project was set up. Run fenrir setup again in your project.",
      );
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
        return;
      }
      await this.adjust(root);
      return;
    }
    if (!legacy) {
      await this.draft(root);
      return;
    }
    await this.migrate(root);
    if (await configExists(join(root, CONFIG_PATH))) await this.adjust(root);
  }

  private get assignment(): Assignment {
    const { worker, reviewer, planner } = this.options;
    return {
      ...(worker ? { worker } : {}),
      ...(reviewer ? { reviewer } : {}),
      ...(planner ? { planner } : {}),
    };
  }

  /** Fails when a chosen agent is not installed. */
  private async installed(root: string): Promise<boolean> {
    const probes = await this.agents(root);
    const missing = [...new Set(Object.values(this.assignment))].filter(
      (kind) => !probes.some((probe) => probe.kind === kind && probe.version),
    );
    for (const kind of missing)
      this.fail("roles", `${kind} was not found. Install its CLI first.`);
    return missing.length === 0;
  }

  /** What the options ask of an existing configuration. */
  private async adjust(root: string): Promise<void> {
    if (Object.keys(this.assignment).length > 0)
      if (!(await this.assign(root))) return;
    if (this.options.separateSessions)
      await this.separate(await loadConfigWithMeta(root));
  }

  /** False when the roles could not be changed as asked. */
  private async assign(root: string): Promise<boolean> {
    if (!(await this.installed(root))) return false;
    const path = join(root, CONFIG_PATH);
    let next: ReturnType<typeof assignRoles>;
    try {
      next = assignRoles(
        await readReplaced(path),
        this.assignment,
        this.io.platform,
      );
    } catch (error) {
      this.fail(
        "roles",
        error instanceof Error ? error.message : String(error),
      );
      return false;
    }
    for (const role of next.sameVendor)
      this.io.out(
        `warn roles: ${role} uses the same agent as the worker. Another vendor finds more.`,
      );
    if (next.changes.length === 0) {
      this.io.out("ok roles: already assigned like this.");
      return true;
    }
    for (const change of next.changes) {
      this.io.out(
        `plan roles: ${change.role} changes from ${change.from} to ${change.to}`,
      );
      this.io.out(`  launch_args: ${JSON.stringify(change.launchArgs)}`);
      if (change.removed.length)
        this.io.out(`  remove: ${change.removed.join(", ")}`);
    }
    const decision = await this.decide("Change these roles?");
    this.report("roles", decision);
    if (decision === "preview" && this.options.separateSessions)
      this.io.out("plan sessions: give the worker its own directory");
    if (decision !== "apply") return false;
    await atomicWrite(path, next.text);
    this.io.out(`ok roles: changed in ${CONFIG_PATH}.`);
    return true;
  }

  /** Gives the worker of an existing configuration its own directory. */
  async separate(
    loaded: Awaited<ReturnType<typeof loadConfigWithMeta>>,
  ): Promise<void> {
    const workers = Object.entries(loaded.config.roles).filter(
      ([name, role]) => name === "worker" || role.packet === "worker",
    );
    if (workers.length === 0)
      this.io.out(`warn sessions: ${CONFIG_PATH} has no worker role.`);
    for (const [name, role] of workers) {
      if (!this.canSeparate(role.kind)) continue;
      const present = roleHome(role);
      const path = present ?? workerHome(role.kind);
      const field = HOME_FIELDS[role.kind];
      if (present === undefined)
        this.io.out(`plan sessions: set roles.${name}.${field} to ${path}`);
      const decision = await this.decide(
        `Give the role ${name} its own directory ${path}?`,
      );
      this.report("sessions", decision);
      if (decision !== "apply") continue;
      if (!(await this.prepareHome(role.kind, path))) continue;
      if (present !== undefined) continue;
      const text = await readReplaced(loaded.path);
      await atomicWrite(loaded.path, setRoleHome(text, name, field, path));
      this.io.out(`ok sessions: roles.${name}.${field} is ${path}.`);
    }
  }

  private canSeparate(kind: AgentKind): kind is HomeKind {
    if (kind !== "agy") return true;
    this.io.out(
      "warn sessions: agy has no setting for its directory, so its sessions stay with your own.",
    );
    return false;
  }

  /** False when the directory cannot be used; the configuration must not name it then. */
  private async prepareHome(kind: HomeKind, path: string): Promise<boolean> {
    const { io } = this;
    const directory = resolveHomePath(path, io.home, io.platform);
    if (directory === null) {
      this.fail("sessions", `${path} is not a path on this system.`);
      return false;
    }
    let prepared: Awaited<ReturnType<typeof prepareWorkerHome>>;
    try {
      prepared = await prepareWorkerHome(kind, directory, io.home, io.env);
    } catch (error) {
      this.fail(
        "sessions",
        `Cannot prepare ${path}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return false;
    }
    if (!prepared.created) {
      io.out(
        `ok sessions: ${path} exists and is used as it is. fenrir doctor shows whether it is logged in.`,
      );
      return true;
    }
    io.out(
      `ok sessions: created ${path}${prepared.copied ? ` with a copy of your ${prepared.copied}` : ""}.`,
    );
    io.out(
      "warn sessions: the worker cannot run until you log in there, unless its provider needs no login:",
    );
    io.out(`  ${loginCommand(kind, path, io.platform)}`);
    return true;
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
    if (!(await this.installed(root))) return;
    const { worker, reviewer } = await this.chooseRoles(probes);
    const separateSessions = await this.wantsSeparateSessions(worker);
    let draft: string;
    try {
      draft = draftConfig({
        probes,
        separateSessions,
        ...this.assignment,
        ...(worker ? { worker } : {}),
        ...(reviewer ? { reviewer } : {}),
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
    const unasked =
      decision === "blocked" || (decision === "preview" && !this.io.isTTY);
    if (unasked && worker && reviewer) this.questions(probes, worker, reviewer);
    if (decision !== "apply") return;
    if (separateSessions && worker && worker !== "agy")
      if (!(await this.prepareHome(worker, workerHome(worker)))) return;
    await mkdir(join(root, ".fenrir"), { recursive: true });
    await atomicWrite(join(root, CONFIG_PATH), draft);
    this.io.out(`ok project: wrote ${CONFIG_PATH}.`);
    this.io.out(
      `ok roles: ${worker} writes the code with full access to your files and the network, ${reviewer} reviews it. To change them, run fenrir setup --worker <agent> --reviewer <agent>.`,
    );
    if (!separateSessions && worker && worker !== "agy")
      this.io.out(
        `ok sessions: the worker's sessions are stored in ${ownDirectory(worker)}, with your own. To keep them apart, run fenrir setup --separate-sessions.`,
      );
    this.io.out(
      'ok next: run fenrir doctor. Then open a new agent session in this project and ask: "Use the fenrir skill to <your requirement>".',
    );
  }

  /**
   * Without a terminal it is usually an agent that runs setup for the user. It
   * gets the questions a terminal would have asked, to pass them on.
   */
  private questions(
    probes: AgentProbe[],
    worker: AgentKind,
    reviewer: AgentKind,
  ): void {
    const { options, io } = this;
    const kinds = installedKinds(probes);
    const asks: string[] = [];
    if (kinds.length > 1 && !options.worker)
      asks.push(
        `Who writes the code: ${kinds.join(", ")}? Default: ${worker}. Option: --worker <agent>`,
      );
    if (kinds.length > 1 && !options.reviewer)
      asks.push(
        `Who reviews it: ${kinds.join(", ")}? Default: ${reviewer}, or another agent than the worker. Option: --reviewer <agent>`,
      );
    if (!options.separateSessions && kinds.some((kind) => kind !== "agy"))
      asks.push(
        "Keep the worker's sessions apart from the user's own? Default: no. It needs another login; agy cannot do it. Option: --separate-sessions",
      );
    io.out("If you run this for a user, ask them before you use --yes:");
    for (const [index, ask] of asks.entries()) io.out(`  ${index + 1}. ${ask}`);
    io.out(
      "  Also tell them that the worker has full access: it can change any of their files and use the network.",
    );
  }

  /** The options decide, then the user in a terminal, then the defaults. */
  private async chooseRoles(probes: AgentProbe[]): Promise<Assignment> {
    const { options, io } = this;
    const kinds = installedKinds(probes);
    const preset = draftWorker(probes);
    if (preset === undefined) return {};
    const asks =
      io.isTTY && !options.yes && !options.dryRun && kinds.length > 1;
    const choose = (question: string, value: AgentKind) =>
      asks ? io.choose(question, kinds, value) : value;
    const worker =
      options.worker ?? (await choose("Who writes the code?", preset));
    const other = draftReviewer(probes, worker);
    const reviewer =
      options.reviewer ?? (await choose("Who reviews it?", other));
    return { worker, reviewer };
  }

  /** Asked only in a terminal: the answer yes costs the user another login. */
  private async wantsSeparateSessions(
    worker: AgentKind | undefined,
  ): Promise<boolean> {
    const { options, io } = this;
    if (worker === undefined) return false;
    if (options.separateSessions) return this.canSeparate(worker);
    if (worker === "agy" || options.yes || options.dryRun || !io.isTTY)
      return false;
    return io.confirm(
      `Keep the worker's sessions out of ${ownDirectory(worker)}? It then has its own directory ${workerHome(worker)} and needs its own login.`,
    );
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
  const projectOption = (
    ["separateSessions", "worker", "reviewer", "planner"] as const
  ).find((name) => options[name]);
  if (options.skillsOnly && projectOption) {
    io.out(
      `fail setup: --${projectOption === "separateSessions" ? "separate-sessions" : projectOption} changes the project; do not use it with --skills-only.`,
    );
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
