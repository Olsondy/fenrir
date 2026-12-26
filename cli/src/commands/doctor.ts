import { constants } from "node:fs";
import { access, lstat, readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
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
  HOME_VARIABLES,
  type Homes,
  homeEnvironment,
  homesFile,
  loadConfigWithMeta,
  loadHomes,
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
    let homes: Homes | undefined;
    try {
      homes = await loadHomes();
    } catch (error) {
      add(
        "homes",
        Object.values(config.roles).some((role) => role.home !== undefined)
          ? "fail"
          : "warn",
        error instanceof Error
          ? error.message
          : `Cannot read a valid homes file. Fix ${homesFile()} and rerun doctor.`,
      );
    }
    if (homes) {
      for (const [name, role] of Object.entries(config.roles)) {
        if (role.home === undefined) continue;
        if (
          role.kind === "agy" ||
          !Object.hasOwn(homes[role.kind] ?? {}, role.home)
        )
          add(
            `role.${name}.home`,
            "fail",
            `Home "${role.home}" is not defined for ${role.kind}. Define it in ${homesFile()}.`,
          );
      }
    }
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

    if (process.platform === "win32") {
      for (const [name, role] of Object.entries(config.roles)) {
        if (role.kind !== "codex") continue;
        const path =
          role.home === undefined ? undefined : homes?.codex?.[role.home];
        const prepared =
          role.home !== undefined && path === undefined
            ? false
            : await elevatedSandboxPrepared(path);
        const diagnosis = diagnoseCodexSandbox(role.launch_args, prepared);
        if (diagnosis)
          add(
            `sandbox.${name}`,
            diagnosis.status,
            role.home === undefined
              ? diagnosis.message
              : `Home "${role.home}": ${diagnosis.message}`,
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
          (role) => role.kind === kind && role.home === undefined,
        );
      const entries = kind === "agy" ? [] : Object.entries(homes?.[kind] ?? {});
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
        for (const [name, path] of entries) {
          const check = `${kind}.home.${name}`;
          const severity = Object.values(config.roles).some(
            (role) => role.kind === kind && role.home === name,
          )
            ? "fail"
            : "warn";
          const login = `Run ${configured} ${kind === "claude" ? "auth login" : "login"} with ${HOME_VARIABLES[kind]} set to the directory of home "${name}".`;
          if (!runnable) {
            add(
              check,
              "warn",
              `not checked: binary unavailable. Fix the binary check and rerun doctor. ${login}`,
            );
            continue;
          }
          try {
            if (!(await stat(path)).isDirectory())
              throw new Error("Expected a directory.");
          } catch {
            add(
              check,
              severity,
              `Home directory is missing or unusable. Create the directory or fix entry ${kind}.${name} in ${homesFile()}.`,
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
            add(
              check,
              "ok",
              "Home directory exists and authentication status probe succeeded.",
            );
          } catch (error) {
            add(
              check,
              severity,
              `Authentication status probe failed (${failure(error)}). ${login}`,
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
