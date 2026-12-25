import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { stringify } from "yaml";
import {
  HOME_VARIABLES,
  homeEnvironment,
  homeNameSchema,
  homeNames,
  homesFile,
  loadHomes,
  providerInArgs,
  resolveHome,
} from "../src/config/index.js";

describe("machine homes", () => {
  let root: string;
  let file: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "fenrir-homes-"));
    file = join(root, "homes.yaml");
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });
  const load = () => loadHomes({ FENRIR_HOMES_FILE: file }, root);

  it.each([
    "",
    " \n\t",
    "# Accounts are commented out.\n",
    "codex:\n",
    "claude:\n  # work: ~/account\n",
    "codex:\nclaude:\n",
  ])("treats an empty document or vendor as no homes (%j)", async (source) => {
    await writeFile(file, source);
    const homes = await load();
    expect(homes).toEqual({});
    expect(homeNames(homes, "codex")).toEqual([]);
    expect(homeNames(homes, "claude")).toEqual([]);
  });

  it("keeps other vendors when one vendor has no entries", async () => {
    await writeFile(file, `codex:\nclaude:\n  work: ${JSON.stringify(root)}\n`);
    const homes = await load();
    expect(homeNames(homes, "codex")).toEqual([]);
    expect(homeNames(homes, "claude")).toEqual(["work"]);
    expect(resolveHome(homes, "claude", "work")).toBe(root);
  });

  it("retains file order for numeric names while keeping path lookup unchanged", async () => {
    await writeFile(
      file,
      `codex:\n  '20': ${JSON.stringify(root)}\n  '3': ${JSON.stringify(root)}\n  work: ${JSON.stringify(root)}\n`,
    );
    const homes = await load();
    expect(homeNames(homes, "codex")).toEqual(["20", "3", "work"]);
    expect(resolveHome(homes, "codex", "3")).toBe(root);
    expect(homeNames(homes, "agy")).toEqual([]);
    expect(homeNames({}, "claude")).toEqual([]);
    const names = homeNames(homes, "codex");
    names.reverse();
    expect(homeNames(homes, "codex")).toEqual(["20", "3", "work"]);
  });

  it("locates the default or overridden file and treats a missing file as no homes", async () => {
    expect(homesFile({}, root)).toBe(join(root, ".fenrir/homes.yaml"));
    expect(homesFile({ FENRIR_HOMES_FILE: file }, root)).toBe(file);
    expect(await load()).toEqual({});
    expect(() => resolveHome({}, "codex", "absent")).toThrow('Home "absent"');
    expect(() => resolveHome({}, "agy", "absent")).toThrow("agy");
    expect(() => resolveHome({ codex: {} }, "codex", "toString")).toThrow(
      "not defined",
    );
  });

  it("expands only a leading home separator and resolves native absolute paths", async () => {
    const entries = { relay: "~/relay", absolute: join(root, "account") };
    await writeFile(
      file,
      stringify({ codex: entries, claude: { work: "~/work" } }),
    );
    const homes = await load();
    expect(resolveHome(homes, "codex", "relay")).toBe(join(root, "relay"));
    expect(resolveHome(homes, "codex", "absolute")).toBe(
      resolve(root, "account"),
    );
    expect(resolveHome(homes, "claude", "work")).toBe(join(root, "work"));
    await writeFile(file, stringify({ codex: { relay: "~\\relay" } }));
    if (process.platform === "win32")
      expect(resolveHome(await load(), "codex", "relay")).toBe(
        join(root, "relay"),
      );
    else await expect(load()).rejects.toThrow("codex.relay");
  });

  it.each([
    "",
    "relative",
    "~",
    "~someone/secret",
    "../secret",
    42,
    null,
    "bad\0path",
  ])(
    "rejects an invalid path without echoing its value (%j)",
    async (value) => {
      await writeFile(file, stringify({ codex: { relay: value } }));
      const error = await load().catch((failure: Error) => failure);
      expect(error).toBeInstanceOf(Error);
      const message = (error as Error).message;
      expect(message).toContain(file);
      expect(message).toContain("codex.relay");
      if (typeof value === "string" && value.length > 2)
        expect(message).not.toContain(value);
    },
  );

  it.each(["agy", "other"])("rejects unknown vendor %s", async (vendor) => {
    await writeFile(
      file,
      stringify({ [vendor]: { relay: join(root, "secret") } }),
    );
    await expect(load()).rejects.toThrow(`${file}: ${vendor}: Unknown vendor`);
  });

  it.each(["", "-start", "a b", "a/b", "x".repeat(65), "ok\n"])(
    "rejects an invalid name %j",
    async (name) => {
      expect(homeNameSchema.safeParse(name).success).toBe(false);
      await writeFile(file, stringify({ codex: { [name]: root } }));
      await expect(load()).rejects.toThrow("Invalid home name");
    },
  );

  it.each([
    "codex: [",
    "codex: {}\ncodex: {}",
    "[]",
    "null",
    "42",
    "false",
    "codex: false",
    "codex: 42",
    'codex: ""',
    "codex: []",
    "!!set { codex }",
    "codex: !!set { relay }",
  ])("rejects malformed YAML or mappings (%j)", async (source) => {
    await writeFile(file, source);
    await expect(load()).rejects.toThrow(file);
  });

  it("copies environments, removing case variants only on Windows", () => {
    const env = Object.freeze({
      CodeX_Home: "old",
      CODEX_HOME: "old",
      KEEP: "yes",
    });
    expect(homeEnvironment("codex", root, env, "win32")).toEqual({
      CODEX_HOME: root,
      KEEP: "yes",
    });
    expect(homeEnvironment("codex", root, env, "linux")).toEqual({
      ...env,
      CODEX_HOME: root,
    });
    expect(env.CODEX_HOME).toBe("old");
    expect(
      homeEnvironment("claude", root, { claude_config_dir: "old" }, "win32"),
    ).toEqual({ CLAUDE_CONFIG_DIR: root });
    expect(HOME_VARIABLES).toEqual({
      codex: "CODEX_HOME",
      claude: "CLAUDE_CONFIG_DIR",
    });
    expect(() => homeEnvironment("agy", root, {})).toThrow("agy");
  });

  it("reads provider only from Codex overrides, with the last override winning", () => {
    for (const args of [
      ["-c", 'model_provider="relay"'],
      ["-cmodel_provider=relay"],
      ["-c=model_provider=relay"],
      ["--config", "model_provider='relay'"],
      ["--config=model_provider=relay"],
    ]) {
      expect(providerInArgs("codex", args)).toBe("relay");
      expect(providerInArgs("claude", args)).toBeNull();
      expect(providerInArgs("agy", args)).toBeNull();
      expect(providerInArgs("codex", [...args, "-cmodel_provider=last"])).toBe(
        "last",
      );
    }
    expect(providerInArgs("codex", [])).toBeNull();
    expect(providerInArgs("codex", ["-cmodel=example"])).toBeNull();
  });
});
