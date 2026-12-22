import { execFile } from "node:child_process";
import { access, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { promisify } from "node:util";
import { within } from "./timing.js";

const exec = promisify(execFile);

export interface HeldWorktree {
  /** Resolves once `git worktree add` for this worktree is under way. */
  started(): Promise<void>;
  /** Lets `git worktree add` finish. */
  release(): Promise<void>;
}

/**
 * Makes `git worktree add` hang for worktrees whose directory has one of these
 * names until the test releases them. A post-checkout hook does it, because git
 * waits for that hook and runs it through its own shell on Windows too.
 */
export async function holdWorktrees<Name extends string>(
  root: string,
  ...names: Name[]
): Promise<Record<Name, HeldWorktree>> {
  const directory = join(root, ".fenrir", "test-hooks");
  await mkdir(directory, { recursive: true });
  const base = directory.replaceAll("\\", "/");
  await writeFile(
    join(directory, "post-checkout"),
    // It also ends when the started file goes away: a failed test leaves no loop.
    `#!/bin/sh
name=$(basename "$PWD")
[ -e "${base}/$name.hold" ] || exit 0
: > "${base}/$name.started"
while [ -e "${base}/$name.started" ] && [ ! -e "${base}/$name.release" ]; do
  sleep 0.05
done
exit 0
`,
    { mode: 0o755 },
  );
  await exec("git", ["config", "core.hooksPath", base], { cwd: root });
  const held = {} as Record<Name, HeldWorktree>;
  for (const name of names) {
    await writeFile(join(directory, `${name}.hold`), "");
    held[name] = {
      async started() {
        const deadline = Date.now() + within(0.4);
        for (;;) {
          const found = await access(join(directory, `${name}.started`)).then(
            () => true,
            () => false,
          );
          if (found) return;
          if (Date.now() >= deadline)
            throw new Error(`git did not start to create worktree ${name}.`);
          await setTimeout(20);
        }
      },
      release: () => writeFile(join(directory, `${name}.release`), ""),
    };
  }
  return held;
}
