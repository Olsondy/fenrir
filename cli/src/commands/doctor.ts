import { constants } from "node:fs";
import { access, lstat, readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { diagnoseWorkerAccess } from "../adapters/access.js";
import {
  diagnoseCodexSandbox,
  elevatedSandboxPrepared,
} from "../adapters/codex-sandbox.js";
import { getAdapter } from "../adapters/index.js";
import { failure, probe } from "../adapters/probe.js";
import { detectRepo } from "../board/github.js";
import {
  CONFIG_PATH,
  type FenrirConfig,
  HOME_FIELDS,
  HOME_VARIABLES,
  homeEnvironment,
  homeLabel,
  loadConfigWithMeta,
  resolveHomePath,
  roleHome,
} from "../config/index.js";
import { resolveRoleFile, shadowedPacket } from "../config/roles.js";
import { isRelativeCommandPath } from "../run/paths.js";
import { projectFile, projectPaths } from "../run/store.js";
import { checkInstalledSkills, skillDirs } from "../skills/install.js";
import { bundledSkillDir } from "../skills/paths.js";

export interface DoctorCheck {
  name: string;
  status: "ok" | "warn" | "fail";
  message: string;
}

export interface DoctorReport {
  checks: DoctorCheck[];
  ok: boolean;
}

/** Split permission entries only outside tool-pattern parentheses. */
function allowsTicketCreate(args: readonly string[]): boolean {
  const allowed = new Set([
    "Bash",
    ...["fenrir", "fenrir ticket", "fenrir ticket create"].flatMap(
      (command) => [`Bash(${command}:*)`, `Bash(${command} *)`],
    ),
  ]);
  for (let index = 0; index < args.length; index++) {
    const arg = args[index] ?? "";
    const flag = /^--(?:allowedTools|allowed-tools)(?:=(.*))?$/.exec(arg);
    if (!flag) continue;
    const values: string[] = [];
    if (flag[1] !== undefined) values.push(flag[1]);
    else {
      while (index + 1 < args.length && !args[index + 1]?.startsWith("-"))
        values.push(args[++index] ?? "");
    }
    for (const value of values) {
      const entries = value.split(/[\s,]+(?![^()]*\))/);
      if (entries.some((entry) => allowed.has(entry))) return true;
    }
  }
  return false;
}

async function readableFile(path: string): Promise<void> {
  if (!(await stat(path)).isFile()) throw new Error("Expected a file.");
  await access(path, constants.R_OK);
}

async function writableDirectory(path: string): Promise<void> {
  if (!(await stat(path)).isDirectory())
    throw new Error("Expected a directory.");
  await access(path, constants.W_OK | constants.X_OK);
}

async function writableWorktreeRoot(root: string): Promise<void> {
  const path = join(root, ".worktree");
  try {
    await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    await writableDirectory(root);
    return;
  }
  await writableDirectory(path);
}

/** Read-only diagnostics; no prompt, login, installation or inference runs. */
export async function doctor(cwd = process.cwd()): Promise<DoctorReport> {
  const checks: DoctorCheck[] = [];
  function add(name: string, status: DoctorCheck["status"], message: string) {
    checks.push({ name, status, message: message.replace(/\s+/g, " ").trim() });
  }

  let root = resolve(cwd);
  try {
    const paths = await projectPaths(cwd);
    root = paths.root;
    add("git", "ok", "Git repository and main checkout found.");
    try {
      const { stdout } = await probe(
        "git",
        ["rev-parse", "--show-toplevel"],
        cwd,
      );
      await writableDirectory(stdout.trim());
      await writableDirectory(root);
      await writableWorktreeRoot(root);
      add(
        "worktree",
        "ok",
        "Current checkout, main checkout and worktree root are writable.",
      );
    } catch {
      add(
        "worktree",
        "fail",
        "Checkout or .worktree root is not writable. Restore directory write/search permissions and ensure .worktree is a directory.",
      );
    }
  } catch {
    add(
      "git",
      "fail",
      "Cannot locate a Git checkout. Install git and run inside a non-bare Git worktree.",
    );
    add(
      "worktree",
      "warn",
      "not checked: Git checkout unavailable. Fix the git check and rerun doctor.",
    );
  }

  let config: FenrirConfig | undefined;
  try {
    const loaded = await loadConfigWithMeta(root);
    config = loaded.config;
    add(
      "config",
      loaded.legacy ? "warn" : "ok",
      loaded.legacy
        ? ".agents/fenrir.yaml is valid but deprecated. Run fenrir setup to move it to .fenrir/config.yaml."
        : `${CONFIG_PATH} is valid.`,
    );
  } catch (error) {
    add(
      "config",
      "fail",
      error instanceof Error
        ? error.message
        : "Cannot load config. Fix .fenrir/config.yaml using docs/cli.md.",
    );
  }

  if (config) {
    for (const [name, role] of Object.entries(config.roles)) {
      try {
        const resolved = resolveRoleFile(root, role);
        await readableFile(resolved.filePath);
        if (resolved.source === "packet")
          add(`role.${name}`, "ok", `Built-in ${resolved.packet} packet.`);
        else {
          const packet = shadowedPacket(resolved.filePath);
          if (packet) {
            const [projectText, builtInText] = await Promise.all([
              readFile(resolved.filePath, "utf8"),
              readFile(
                join(bundledSkillDir("fenrir"), "roles", `${packet}.md`),
                "utf8",
              ),
            ]);
            if (
              projectText.replace(/\r\n/g, "\n") !==
              builtInText.replace(/\r\n/g, "\n")
            ) {
              add(
                `role.${name}`,
                "warn",
                `${resolved.filePath} differs from the built-in ${packet} packet. Keep it if the change is intended, or use packet: ${packet}.`,
              );
              continue;
            }
          }
          add(`role.${name}`, "ok", "Role instructions are readable.");
        }
      } catch {
        if ("packet" in role && role.packet !== undefined) {
          add(
            `role.${name}`,
            "fail",
            `Built-in ${role.packet} packet is missing from the installed fenrir. Reinstall fenrir.`,
          );
          continue;
        }
        add(
          `role.${name}`,
          "fail",
          `Create a readable instructions file inside the project and fix roles.${name}.instructions.`,
        );
      }
    }

    for (const [name, role] of Object.entries(config.roles)) {
      if (role.kind === "codex") continue;
      if (name !== "worker" && role.packet !== "worker") continue;
      const diagnosis = diagnoseWorkerAccess(role.kind, role.launch_args);
      if (diagnosis) add(`access.${name}`, diagnosis.status, diagnosis.message);
    }

    if (process.platform === "win32") {
      for (const [name, role] of Object.entries(config.roles)) {
        if (role.kind !== "codex") continue;
        const path =
          role.codex_home === undefined
            ? undefined
            : resolveHomePath(role.codex_home);
        const prepared =
          path === null ? false : await elevatedSandboxPrepared(path);
        const diagnosis = diagnoseCodexSandbox(
          role.launch_args,
          prepared,
          role.codex_home === undefined
            ? undefined
            : `roles.${name}.codex_home`,
        );
        if (diagnosis)
          add(
            `sandbox.${name}`,
            diagnosis.status,
            role.codex_home === undefined
              ? diagnosis.message
              : `${homeLabel(role.codex_home)}: ${diagnosis.message}`,
          );
      }
    }

    for (const kind of new Set([
      ...Object.values(config.roles).map((role) => role.kind),
      ...(config.host ? [config.host.kind] : []),
    ])) {
      const configured = config.agents[kind].command;
      const command = isRelativeCommandPath(configured)
        ? resolve(root, configured)
        : configured;
      const adapter = getAdapter(kind, {
        agents: { ...config.agents, [kind]: { command } },
      });
      const defaultAuth =
        config.host?.kind === kind ||
        Object.values(config.roles).some(
          (role) => role.kind === kind && roleHome(role) === undefined,
        );
      let runnable = true;
      try {
        const version = await adapter.version();
        add(`${kind}.binary`, "ok", `${configured} runs (${version}).`);
        // Merged adapters publish exact pins, including unions of exact pins.
        const tested = adapter.testedVersionRange
          .split("||")
          .some((pin) => pin.trim().replace(/^=/, "") === version);
        add(
          `${kind}.version`,
          tested ? "ok" : "warn",
          tested
            ? `${version} is in tested range ${adapter.testedVersionRange}.`
            : `version drift: ${version} is outside tested range ${adapter.testedVersionRange}. Use a tested version or validate the adapter before updating its tested range.`,
        );
      } catch (error) {
        add(
          `${kind}.binary`,
          "fail",
          `Cannot run ${configured} --version (${failure(error)}). Install the CLI or fix agents.${kind}.command and executable permissions.`,
        );
        add(
          `${kind}.version`,
          "warn",
          "not checked: version unavailable. Fix the binary check and rerun doctor.",
        );
        if (defaultAuth)
          add(
            `${kind}.auth`,
            "warn",
            "not checked: binary unavailable. Fix the binary check and rerun doctor.",
          );
        runnable = false;
      }

      if (kind !== "agy") {
        for (const [name, role] of Object.entries(config.roles)) {
          const setting = roleHome(role);
          if (role.kind !== kind || setting === undefined) continue;
          const check = `role.${name}.${HOME_FIELDS[kind]}`;
          const path = resolveHomePath(setting);
          if (path === null) {
            add(
              check,
              "fail",
              "Not an absolute path on this system. Use a path that starts with ~/ or an absolute path.",
            );
            continue;
          }
          const label = homeLabel(path);
          const login = `Unless its provider needs no login, run ${configured} ${kind === "claude" ? "auth login" : "login"} with ${HOME_VARIABLES[kind]} set to this directory.`;
          try {
            if (!(await stat(path)).isDirectory())
              throw new Error("Expected a directory.");
          } catch {
            add(
              check,
              "fail",
              `Directory ${label} is missing or unusable. Create it, or remove ${HOME_FIELDS[kind]} from the role.`,
            );
            continue;
          }
          if (!runnable) {
            add(
              check,
              "warn",
              `${label}: login not checked: binary unavailable.`,
            );
            continue;
          }
          try {
            await probe(
              command,
              kind === "claude" ? ["auth", "status"] : ["login", "status"],
              root,
              homeEnvironment(kind, path),
            );
            add(check, "ok", `Directory ${label} exists and is logged in.`);
          } catch (error) {
            // Not a failure: a provider in the directory's own settings may need no login.
            add(
              check,
              "warn",
              `Directory ${label} is not logged in (${failure(error)}). ${login}`,
            );
          }
        }
      }
      if (!runnable || !defaultAuth) continue;
      if (kind === "agy") {
        add(
          "agy.auth",
          "warn",
          "not checked: no supported non-billing auth probe. Verify authentication manually using the CLI's documented sign-in flow.",
        );
      } else {
        const args =
          kind === "claude" ? ["auth", "status"] : ["login", "status"];
        try {
          await probe(command, args, root);
          add(
            `${kind}.auth`,
            "ok",
            "Authentication status probe succeeded (no inference request).",
          );
        } catch (error) {
          add(
            `${kind}.auth`,
            "fail",
            `Authentication status probe failed (${failure(error)}). Run ${configured} ${kind === "claude" ? "auth login" : "login"}, or verify that the configured CLI supports ${args.join(" ")}.`,
          );
        }
      }
    }

    for (const skill of config.skills.optional) {
      try {
        const source = projectFile(root, skill.source);
        await readableFile(
          (await stat(source)).isDirectory()
            ? join(source, "SKILL.md")
            : source,
        );
        add(
          `skill.${skill.name}`,
          "ok",
          `Found readable skill at ${skill.source}.`,
        );
      } catch {
        add(
          `skill.${skill.name}`,
          "warn",
          `using built-in fallback: ${skill.fallback} Install a readable skill file or directory containing SKILL.md at ${skill.source}, or fix skills.optional source.`,
        );
      }
    }
  }

  const { skillsDir } = skillDirs();
  const installed = await checkInstalledSkills(skillsDir).catch(
    (error: NodeJS.ErrnoException) => {
      add(
        "skills",
        "warn",
        `Cannot read ${skillsDir} (${error.code ?? "unknown error"}). Check its permissions, then run fenrir setup.`,
      );
      return [];
    },
  );
  for (const skill of installed) {
    add(
      `skills.${skill.name}`,
      skill.state === "ok" ? "ok" : "warn",
      skill.state === "ok"
        ? "installed copy is current."
        : skill.state === "missing"
          ? "missing; run fenrir setup"
          : "differs from the skills bundled with this fenrir; run fenrir setup",
    );
  }

  // gh is required where the project is on GitHub: fenrir pushes and opens pull
  // requests through it, and the board reads specs through it.
  const repo = await detectRepo(root);
  if (repo) {
    add("github.repo", "ok", `GitHub repository ${repo}.`);
    if (config?.host && !allowsTicketCreate(config.host.launch_args))
      add(
        "host.ticket",
        "warn",
        'Add --allowedTools and "Bash(fenrir ticket:*)" to host.launch_args (or add that entry to the existing allowed tools). This is only needed for runs that are split.',
      );
    try {
      await probe("gh", ["auth", "status"], root);
      add("gh.auth", "ok", "gh auth status succeeded.");
    } catch (error) {
      add(
        "gh.auth",
        "fail",
        `gh auth status failed (${failure(error)}). Install GitHub CLI and run gh auth login, or repair GH_TOKEN/GITHUB_TOKEN.`,
      );
    }
  } else {
    add(
      "github.repo",
      "warn",
      "No GitHub remote: the board shows runs only, and pull requests cannot be opened from this project. Add a github.com remote (origin) to use them.",
    );
    add("gh.auth", "warn", "not checked: the project has no GitHub remote.");
  }

  return { checks, ok: !checks.some((check) => check.status === "fail") };
}

export function formatDoctor(report: DoctorReport, json = false): string {
  return json
    ? JSON.stringify(report)
    : report.checks
        .map((check) =>
          `${check.status} ${check.name}: ${check.message}`
            .replace(/\s+/g, " ")
            .trim(),
        )
        .join("\n");
}
