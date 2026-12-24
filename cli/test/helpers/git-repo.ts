import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);

export interface TemplateRepoOptions {
  /** Files written before the first commit: path relative to the root -> content. */
  files?: Record<string, string>;
  /** Make a first commit (default true; empty when there are no files to commit). */
  commit?: boolean;
  /** URL of an `origin` remote. */
  remote?: string;
  /** Extra preparation, run once on the template. Must not store absolute paths. */
  setup?: (directory: string) => Promise<void>;
}

export interface RepoTemplate {
  /** A fresh copy in its own temporary directory; returns its real path. */
  copy(prefix: string): Promise<string>;
  dispose(): Promise<void>;
}

export async function createRepoTemplate(
  options: TemplateRepoOptions = {},
): Promise<RepoTemplate> {
  const template = await realpath(
    await mkdtemp(join(tmpdir(), "fenrir-template-")),
  );
  const gitOptions = { cwd: template, windowsHide: true };
  try {
    await exec("git", ["init", "-b", "main"], gitOptions);
    await exec("git", ["config", "user.name", "Test User"], gitOptions);
    await exec("git", ["config", "user.email", "test@example.com"], gitOptions);
    for (const [file, content] of Object.entries(options.files ?? {})) {
      const path = join(template, file);
      await mkdir(join(path, ".."), { recursive: true });
      await writeFile(path, content);
    }
    await options.setup?.(template);
    if (options.remote)
      await exec("git", ["remote", "add", "origin", options.remote], {
        ...gitOptions,
      });
    if (options.commit !== false) {
      const files = Object.keys(options.files ?? {});
      if (files.length > 0)
        await exec("git", ["add", "--", ...files], { ...gitOptions });
      await exec(
        "git",
        [
          "commit",
          ...(files.length === 0 ? ["--allow-empty"] : []),
          "-m",
          "test: initialize fixture",
        ],
        { ...gitOptions },
      );
    }
  } catch (error) {
    await rm(template, {
      recursive: true,
      force: true,
      maxRetries: 20,
      retryDelay: 100,
    });
    throw error;
  }
  return {
    async copy(prefix: string) {
      const directory = await realpath(
        await mkdtemp(join(tmpdir(), `${prefix}-`)),
      );
      await cp(template, directory, { recursive: true, force: true });
      return realpath(directory);
    },
    async dispose() {
      await rm(template, {
        recursive: true,
        force: true,
        maxRetries: 20,
        retryDelay: 100,
      });
    },
  };
}
