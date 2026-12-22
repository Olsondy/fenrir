import { access } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { codexConfigValue } from "../config/schema.js";

export interface SandboxDiagnosis {
  status: "ok" | "warn";
  message: string;
}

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
 * What a codex role can run on Windows, judged from its launch args.
 * Undefined when the role chose to run without a sandbox.
 */
export function diagnoseCodexSandbox(
  args: readonly string[],
  prepared: boolean,
): SandboxDiagnosis | undefined {
  if (args.some((arg) => /danger-full-access|dangerously-bypass/.test(arg)))
    return undefined;
  const readOnly = args.some((arg) =>
    /^(?:--sandbox=|-s=?)?read-only$/.test(arg),
  );
  const mode = codexConfigValue(args, "windows.sandbox");
  if (mode === "elevated")
    return prepared
      ? { status: "ok", message: "Codex's elevated Windows sandbox is set up." }
      : {
          status: "warn",
          message:
            "Codex's elevated Windows sandbox is not set up for this user, so the role may be unable to run commands. Start codex once in a terminal and accept its sandbox setup (administrator approval). See docs/cli.md#windows.",
        };
  if (mode === "unelevated")
    return readOnly
      ? { status: "ok", message: "Codex's unelevated Windows sandbox is set." }
      : {
          status: "warn",
          message: `In Codex's unelevated Windows sandbox, Node cannot read the output of processes it starts, so many test runners and builds fail with spawn EPERM. Use ${setting("elevated")} in launch_args, or see docs/cli.md#windows for what still runs.`,
        };
  return {
    status: "warn",
    message: `launch_args do not choose a Windows sandbox, so Codex's own configuration decides whether commands run. Add ${setting(readOnly ? "unelevated" : "elevated")}. See docs/cli.md#windows.`,
  };
}
