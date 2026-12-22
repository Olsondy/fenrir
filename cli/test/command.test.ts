import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveCommand } from "../src/run/command.js";
import { isInside } from "../src/run/paths.js";
import { retryTransient } from "../src/run/store.js";
import { windows } from "./helpers/platform.js";

describe("child processes", () => {
  it("never open a console window on Windows", async () => {
    const source = new URL("../src/", import.meta.url);
    const violations: string[] = [];
    for (const file of await readdir(source, { recursive: true })) {
      if (!file.endsWith(".ts")) continue;
      const text = await readFile(
        new URL(file.replaceAll("\\", "/"), source),
        "utf8",
      );
      if (!text.includes('from "node:child_process"')) continue;
      for (const match of text.matchAll(
        /(?<![\w.])(?:spawn|fork|execFile|execute)\((?=[^)])/g,
      )) {
        // `execute` is the promise form of execFile where a file defines it so.
        if (
          match[0].startsWith("execute") &&
          !text.includes("execute = promisify(execFile)")
        )
          continue;
        // A declaration of the same name, not a call.
        if (/function $/.test(text.slice(0, match.index))) continue;
        let end = match.index + match[0].length;
        for (let depth = 1; depth > 0 && end < text.length; end++)
          depth += text[end] === "(" ? 1 : text[end] === ")" ? -1 : 0;
        if (!text.slice(match.index, end).includes("windowsHide: true"))
          violations.push(
            `${file}: ${match[0]}…) needs windowsHide: true; without it a detached fenrir process opens a window on the user's desktop`,
          );
      }
    }
    expect(violations, violations.join("\n")).toEqual([]);
  });
});

describe("isInside", () => {
  it("accepts strict descendants only", () => {
    const root = join(tmpdir(), "project");
    expect(isInside(root, join(root, ".worktree", "feat", "x"))).toBe(true);
    expect(isInside(root, root)).toBe(false);
    expect(isInside(root, join(root, "..", "other"))).toBe(false);
    expect(isInside(root, `${root}-sibling`)).toBe(false);
    expect(isInside(root, join(root, "..file"))).toBe(true);
  });
});

describe("resolveCommand", () => {
  it("returns POSIX argv unchanged", async () => {
    expect(
      await resolveCommand(["codex", "exec", "a\nb"], { platform: "linux" }),
    ).toEqual(["codex", "exec", "a\nb"]);
  });

  describe.skipIf(!windows)("on Windows", () => {
    let bin: string;
    const node = "C:\\node\\node.exe";

    beforeEach(async () => {
      bin = await mkdtemp(join(tmpdir(), "fenrir-command-"));
    });

    afterEach(async () => {
      await rm(bin, { recursive: true, force: true });
    });

    function env() {
      return { PATH: bin, PATHEXT: ".COM;.EXE;.BAT;.CMD" };
    }

    it("unwraps an npm .cmd shim to node and its entry script", async () => {
      const entry = join(bin, "node_modules", "@vendor", "cli", "bin");
      await mkdir(entry, { recursive: true });
      await writeFile(
        join(bin, "vendor.cmd"),
        '@ECHO off\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@vendor\\cli\\bin\\vendor.js" %*\r\n',
      );
      expect(
        await resolveCommand(["vendor", "exec", "multi\nline"], {
          env: env(),
          nodePath: node,
        }),
      ).toEqual([node, join(entry, "vendor.js"), "exec", "multi\nline"]);
    });

    it("prefers an .exe and runs .js entries with node", async () => {
      await writeFile(join(bin, "agent.exe"), "");
      await writeFile(join(bin, "agent.cmd"), "");
      await writeFile(join(bin, "tool.js"), "");
      const options = { env: env(), nodePath: node };
      expect(await resolveCommand(["agent", "-p"], options)).toEqual([
        join(bin, "agent.exe"),
        "-p",
      ]);
      expect(await resolveCommand([join(bin, "tool.js")], options)).toEqual([
        node,
        join(bin, "tool.js"),
      ]);
    });

    it("rejects batch files it cannot unwrap and leaves unknown commands", async () => {
      await writeFile(join(bin, "custom.bat"), "@echo hi\r\n");
      const options = { env: env(), nodePath: node };
      await expect(resolveCommand(["custom"], options)).rejects.toThrow(
        "agents.<kind>.command",
      );
      expect(await resolveCommand(["missing", "x"], options)).toEqual([
        "missing",
        "x",
      ]);
    });
  });
});

describe("retryTransient", () => {
  function failing(code: string, times: number) {
    let calls = 0;
    const operation = async () => {
      calls += 1;
      if (calls <= times) throw Object.assign(new Error(code), { code });
      return "done";
    };
    return { operation, calls: () => calls };
  }

  it("retries Windows sharing violations until the operation succeeds", async () => {
    const { operation, calls } = failing("EPERM", 3);
    expect(await retryTransient(operation, "win32")).toBe("done");
    expect(calls()).toBe(4);
  });

  it("does not retry on POSIX or for other errors", async () => {
    await expect(
      retryTransient(failing("EPERM", 1).operation, "linux"),
    ).rejects.toThrow("EPERM");
    await expect(
      retryTransient(failing("ENOENT", 1).operation, "win32"),
    ).rejects.toThrow("ENOENT");
  });
});
