import { spawn } from "node:child_process";
import { once } from "node:events";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export default class DescendantReporter {
  async onTestRunEnd() {
    // Spawn from Vitest itself: a worker's retained pipe also delays pool shutdown.
    const child = spawn(
      process.execPath,
      [fileURLToPath(new URL("./descendant.cjs", import.meta.url))],
      {
        detached: true,
        stdio: ["ignore", "inherit", "inherit", "ipc"],
        windowsHide: true,
      },
    );
    writeFileSync(
      join(process.env.FENRIR_FIXTURE_STATE, "descendant.pid"),
      String(child.pid),
    );
    await once(child, "message");
    child.disconnect();
    child.unref();
    const tail = `${"x".repeat(256 * 1024)}tail\n`;
    process.stdout.write(tail);
    process.stderr.write(tail);
  }
}
