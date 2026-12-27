import { access } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { codexConfigValue } from "../config/schema.js";

export interface SandboxDiagnosis {
  status: "ok" | "warn";
  message: string;
}

const SETUP_COMMAND = "codex sandbox setup --elevated --current-user";

const setting = (mode: string) => `-c 'windows.sandbox="${mode}"'`;

/**
 * Whether Codex has prepared its elevated Windows sandbox for this user.
 * Only the marker's presence counts; its content belongs to Codex.
 */
export async function elevatedSandboxPrepared(
  codexHome = process.env.CODEX_HOME?.trim() || join(homedir(), ".codex"),
): Promise<boolean> {
  return access(join(codexHome, ".sandbox", "setup_marker.json")).then(
    () => true,
    () => false,
  );
}

/**
 * The sandbox mode launch args choose: the last `--sandbox x`, `--sandbox=x`,
 * `-s x`, `-s=x` or `-sx`, else a `sandbox_mode` override. The bypass flags
 * count as `danger-full-access`.
 */
function sandboxMode(args: readonly string[]): string | undefined {
  if (
    args.includes("--yolo") ||
    args.includes("--dangerously-bypass-approvals-and-sandbox")
  )
    return "danger-full-access";
  let mode: string | undefined;
  for (const [index, arg] of args.entries()) {
    if (arg === "--sandbox" || arg === "-s") mode = args[index + 1];
    else mode = /^(?:--sandbox=|-s=?)(.+)$/.exec(arg)?.[1] ?? mode;
  }
  return mode ?? codexConfigValue(args, "sandbox_mode");
}

/**
 * What a codex role can run on Windows, judged from its launch args.
 * Undefined when the role chose to run without a sandbox. `homeField` is the
 * setting that gives the role its own directory, where Codex may refuse the setup.
 */
export function diagnoseCodexSandbox(
  args: readonly string[],
  prepared: boolean,
  homeField?: string,
): SandboxDiagnosis | undefined {
  const sandbox = sandboxMode(args);
  if (sandbox === "danger-full-access") return undefined;
  const readOnly = sandbox === "read-only";
  const mode = codexConfigValue(args, "windows.sandbox");
  if (mode === "elevated")
    return prepared
      ? { status: "ok", message: "Codex's elevated Windows sandbox is set up." }
      : {
          status: "warn",
          message: `Codex's elevated Windows sandbox is not set up ${homeField ? "in this directory" : "for this user"}, so the role may be unable to run commands. ${homeField ? `Remove ${homeField} to use the sandbox of your default Codex directory` : `Run "${SETUP_COMMAND}" once in an administrator terminal`}, or run the role without a sandbox. See docs/cli.md#codexs-sandbox-on-windows.`,
        };
  if (mode === "unelevated")
    return readOnly
      ? { status: "ok", message: "Codex's unelevated Windows sandbox is set." }
      : {
          status: "warn",
          message: `In Codex's unelevated Windows sandbox, Node cannot read the output of processes it starts, so many test runners and builds fail with spawn EPERM. Use ${setting("elevated")} in launch_args, or see docs/cli.md#windows for what still runs.`,
        };
  const advised = setting(readOnly ? "unelevated" : "elevated");
  return {
    status: "warn",
    message:
      mode === undefined
        ? `launch_args do not choose a Windows sandbox, so Codex's own configuration decides whether commands run. Add ${advised}. See docs/cli.md#windows.`
        : `launch_args set windows.sandbox to "${mode}", which is neither elevated nor unelevated. Use ${advised}. See docs/cli.md#windows.`,
  };
}
