import { describe, expect, it } from "vitest";
import {
  HOME_VARIABLES,
  homeEnvironment,
  homeLabel,
  providerInArgs,
  resolveHomePath,
  roleHome,
} from "../src/config/index.js";

const homeDirectories = {
  linux: "/users/example",
  win32: "C:\\Users\\example",
};
const homePaths: {
  platform: keyof typeof homeDirectories;
  value: string;
  expected: string | null;
}[] = [
  { platform: "linux", value: "/accounts/work", expected: "/accounts/work" },
  { platform: "linux", value: "/", expected: "/" },
  { platform: "linux", value: "~/work", expected: "/users/example/work" },
  {
    platform: "linux",
    value: "~/nested/../work",
    expected: "/users/example/work",
  },
  {
    platform: "linux",
    value: "~/C:\\other",
    expected: "/users/example/C:\\other",
  },
  { platform: "linux", value: "~\\work", expected: null },
  { platform: "linux", value: "~/", expected: null },
  { platform: "linux", value: "~//tmp/other", expected: null },
  { platform: "linux", value: "~/\\other", expected: "/users/example/\\other" },
  { platform: "linux", value: "C:\\accounts\\work", expected: null },
  { platform: "linux", value: "relative-account", expected: null },
  { platform: "linux", value: "~other/work", expected: null },
  { platform: "linux", value: "", expected: null },
  {
    platform: "win32",
    value: "C:\\accounts\\work",
    expected: "C:\\accounts\\work",
  },
  {
    platform: "win32",
    value: "D:/accounts/work",
    expected: "D:\\accounts\\work",
  },
  { platform: "win32", value: "C:\\", expected: "C:\\" },
  {
    platform: "win32",
    value: "\\\\server\\share\\work",
    expected: "\\\\server\\share\\work",
  },
  {
    platform: "win32",
    value: "//server/share/work",
    expected: "\\\\server\\share\\work",
  },
  {
    platform: "win32",
    value: "\\\\server\\share",
    expected: "\\\\server\\share\\",
  },
  { platform: "win32", value: "~/work", expected: "C:\\Users\\example\\work" },
  { platform: "win32", value: "~\\work", expected: "C:\\Users\\example\\work" },
  {
    platform: "win32",
    value: "~/nested/../work",
    expected: "C:\\Users\\example\\work",
  },
  { platform: "win32", value: "/accounts/work", expected: null },
  { platform: "win32", value: "\\accounts\\work", expected: null },
  { platform: "win32", value: "C:accounts\\work", expected: null },
  { platform: "win32", value: "\\\\server", expected: null },
  { platform: "win32", value: "//server/", expected: null },
  { platform: "win32", value: "~/", expected: null },
  { platform: "win32", value: "~\\", expected: null },
  { platform: "win32", value: "~//tmp/other", expected: null },
  { platform: "win32", value: "~/C:\\other", expected: null },
  { platform: "win32", value: "~\\D:/other", expected: null },
  { platform: "win32", value: "~/C:other", expected: null },
  { platform: "win32", value: "~/\\other", expected: null },
  { platform: "win32", value: "~/\\\\server\\share", expected: null },
  { platform: "win32", value: "relative-account", expected: null },
  { platform: "win32", value: "~other/work", expected: null },
  { platform: "win32", value: "", expected: null },
];

describe("agent directories", () => {
  const root = "/accounts/work";

  it.each(homePaths)(
    "resolves $value on $platform",
    ({ platform, value, expected }) => {
      expect(resolveHomePath(value, homeDirectories[platform], platform)).toBe(
        expected,
      );
    },
  );

  it("reads the field of the role's vendor and shows only the directory's name", () => {
    expect(roleHome({ kind: "codex", codex_home: "~/a" })).toBe("~/a");
    expect(roleHome({ kind: "claude", claude_config_dir: "~/b" })).toBe("~/b");
    expect(roleHome({ kind: "codex" })).toBeUndefined();
    expect(roleHome({ kind: "agy" })).toBeUndefined();
    for (const path of ["~/x/work", "/x/work/", "C:\\x\\work", "~\\work"])
      expect(homeLabel(path)).toBe("work");
    expect(homeLabel("/")).toBe("/");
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
