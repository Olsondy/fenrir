import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ConfigEditError,
  configRevision,
  editRoleModel,
  setRoleModel,
} from "../src/config/index.js";

const CONFIG = `# Team profile for acme-shop.
roles:
  # plan partner: a second vendor
  planner:
    packet: plan-partner
    kind: agy
    launch_args: []
  worker:
    packet: worker
    kind: codex
    model: model-a   # the worker's model
    launch_args: [--sandbox, workspace-write]
  pinned:
    packet: reviewer
    kind: codex
    launch_args: [--model, model-z]
plan_partner: planner
review:
  role: planner
  max_cycles: 2
`;

/** Lines that differ between two texts, in order. */
function changedLines(before: string, after: string): string[] {
  const a = before.split("\n");
  const b = after.split("\n");
  return [
    ...a.filter((line) => !b.includes(line)).map((line) => `- ${line}`),
    ...b.filter((line) => !a.includes(line)).map((line) => `+ ${line}`),
  ];
}

describe("setRoleModel", () => {
  it("changes only the model line and keeps every comment", () => {
    expect(
      changedLines(CONFIG, setRoleModel(CONFIG, "planner", "model-b")),
    ).toEqual(["+     model: model-b"]);
    expect(
      changedLines(CONFIG, setRoleModel(CONFIG, "worker", "model-c")),
    ).toEqual([
      "-     model: model-a   # the worker's model",
      "+     model: model-c   # the worker's model",
    ]);
    expect(changedLines(CONFIG, setRoleModel(CONFIG, "worker", null))).toEqual([
      "-     model: model-a   # the worker's model",
    ]);
  });

  it("leaves flow sequences and spacing elsewhere exactly as written", () => {
    for (const [role, model] of [
      ["planner", "model-b"],
      ["worker", null],
      ["worker", "123"],
    ] as const) {
      const after = setRoleModel(CONFIG, role, model);
      expect(after).toContain("launch_args: [--sandbox, workspace-write]");
      expect(after).toContain("launch_args: [--model, model-z]");
      expect(after.startsWith("# Team profile for acme-shop.")).toBe(true);
    }
    // A value YAML would read as another type is quoted.
    expect(setRoleModel(CONFIG, "worker", "123")).toContain('model: "123"');
  });

  it("splices a file that uses anchors and aliases", () => {
    const aliases = Array.from({ length: 40 }, (_, n) => `x${n}: *args`).join(
      "\n",
    );
    const text = CONFIG.replace(
      "launch_args: [--sandbox, workspace-write]",
      "launch_args: &args [--sandbox, workspace-write]",
    ).concat(`extra:\n${aliases.replace(/^/gm, "  ")}\n`);
    expect(setRoleModel(text, "planner", "model-b")).toBe(
      text.replace(
        "    packet: plan-partner\n",
        "    model: model-b\n    packet: plan-partner\n",
      ),
    );
  });

  it("refuses a role the file does not have", () => {
    expect(() => setRoleModel(CONFIG, "nobody", "m")).toThrow(ConfigEditError);
  });
});

describe("editRoleModel", () => {
  let root: string;
  let file: string;
  const edit = (role: string, model: string | null, revision?: string) =>
    editRoleModel(root, role, model, {
      expectedRevision: revision ?? configRevision(CONFIG),
    });
  const rejects = async (promise: Promise<unknown>, code: string) => {
    await expect(promise).rejects.toMatchObject({ code });
    expect(await readFile(file, "utf8")).toBe(CONFIG);
  };

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "fenrir-edit-"));
    await mkdir(join(root, ".fenrir"));
    file = join(root, ".fenrir/config.yaml");
    await writeFile(file, CONFIG);
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("writes the new model atomically and returns the new revision", async () => {
    const result = await edit("planner", "model-b");
    const text = await readFile(file, "utf8");
    expect(text).toContain("model: model-b");
    expect(result).toMatchObject({
      legacy: false,
      revision: configRevision(text),
    });
    expect(await readdir(join(root, ".fenrir"))).toEqual(["config.yaml"]);
  });

  it("keeps the file's permissions", async () => {
    if (process.platform === "win32") return;
    const { chmod } = await import("node:fs/promises");
    // 0o664 has a group write bit that the usual umask (0o022) would drop.
    for (const mode of [0o640, 0o664]) {
      await writeFile(file, CONFIG);
      await chmod(file, mode);
      await edit("planner", "model-b");
      expect((await stat(file)).mode & 0o777).toBe(mode);
    }
  });

  it("refuses a stale revision, unknown roles, bad names and models set in launch_args", async () => {
    await rejects(edit("planner", "model-b", "0".repeat(64)), "configConflict");
    await rejects(edit("nobody", "model-b"), "unknownRole");
    await rejects(edit("planner", "-m"), "invalidModel");
    await rejects(edit("planner", "a\u0007b"), "invalidModel");
    await rejects(edit("pinned", "model-b"), "modelInLaunchArgs");
    // A locked role is not cleared either.
    await rejects(edit("pinned", null), "modelInLaunchArgs");
    // Names of Object.prototype members are not roles.
    await rejects(edit("toString", "model-b"), "unknownRole");
    await rejects(edit("constructor", null), "unknownRole");
  });

  it("edits the legacy file in place and never creates run state", async () => {
    await rm(join(root, ".fenrir"), { recursive: true });
    await mkdir(join(root, ".agents"));
    const legacy = join(root, ".agents/fenrir.yaml");
    await writeFile(legacy, CONFIG);
    const result = await edit("worker", null);
    expect(result.legacy).toBe(true);
    expect(await readFile(legacy, "utf8")).not.toContain("model-a");
    await expect(stat(join(root, ".fenrir"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("writes the trimmed name, and treats alias bombs as an invalid file", async () => {
    await edit("planner", "  model-b  ");
    expect(await readFile(file, "utf8")).toContain("    model: model-b\n");
    const bomb = `a: &a [x, x, x, x, x, x, x, x, x, x]
b: &b [*a, *a, *a, *a, *a, *a, *a, *a, *a, *a]
c: &c [*b, *b, *b, *b, *b, *b, *b, *b, *b, *b]
d: [*c, *c, *c, *c, *c, *c, *c, *c, *c, *c]
`;
    await writeFile(file, CONFIG + bomb);
    await expect(
      editRoleModel(root, "planner", "m", {
        expectedRevision: configRevision(CONFIG + bomb),
      }),
    ).rejects.toMatchObject({ code: "configInvalid", status: 422 });
  });

  it("reports a missing configuration", async () => {
    await rm(file);
    await expect(edit("planner", "m")).rejects.toMatchObject({
      code: "configMissing",
      status: 422,
    });
  });
});
