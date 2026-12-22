import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  diagnoseCodexSandbox,
  elevatedSandboxPrepared,
} from "../src/adapters/codex-sandbox.js";
import { codexConfigValue } from "../src/config/schema.js";

const write = ["--sandbox", "workspace-write"];
const elevated = ["-c", 'windows.sandbox="elevated"'];
const unelevated = ["-c", 'windows.sandbox="unelevated"'];

it("reads a Codex config override in every spelling; the last one wins", () => {
  for (const args of [
    ["-c", 'windows.sandbox="elevated"'],
    ["--config", "windows.sandbox = 'elevated'"],
    ["-cwindows.sandbox=elevated"],
    ["-c=windows.sandbox=elevated"],
    ["--config=windows.sandbox=elevated"],
    [...unelevated, ...elevated],
  ])
    expect(codexConfigValue(args, "windows.sandbox")).toBe("elevated");
  expect(codexConfigValue(write, "windows.sandbox")).toBeUndefined();
});

it("accepts the elevated sandbox only once Codex has set it up", () => {
  expect(diagnoseCodexSandbox([...write, ...elevated], true)?.status).toBe(
    "ok",
  );
  expect(diagnoseCodexSandbox([...write, ...elevated], false)).toMatchObject({
    status: "warn",
    message: expect.stringContaining("administrator approval"),
  });
});

it("warns a role that writes in the unelevated sandbox, not a read-only one", () => {
  expect(diagnoseCodexSandbox([...write, ...unelevated], true)).toMatchObject({
    status: "warn",
    message: expect.stringContaining("spawn EPERM"),
  });
  for (const readOnly of [["--sandbox", "read-only"], ["--sandbox=read-only"]])
    expect(
      diagnoseCodexSandbox([...readOnly, ...unelevated], false)?.status,
    ).toBe("ok");
});

it("names the setting to add when launch args leave it out", () => {
  expect(diagnoseCodexSandbox(write, true)?.message).toContain(
    'windows.sandbox="elevated"',
  );
  expect(
    diagnoseCodexSandbox(["--sandbox", "read-only"], true)?.message,
  ).toContain('windows.sandbox="unelevated"');
});

it("says nothing about a role without a sandbox", () => {
  expect(
    diagnoseCodexSandbox(["--sandbox", "danger-full-access"], true),
  ).toBeUndefined();
});

it("recognizes Codex's setup marker", async () => {
  const home = await mkdtemp(join(tmpdir(), "fenrir-codex-"));
  try {
    expect(await elevatedSandboxPrepared(home)).toBe(false);
    await mkdir(join(home, ".sandbox"));
    await writeFile(join(home, ".sandbox", "setup_marker.json"), "{}");
    expect(await elevatedSandboxPrepared(home)).toBe(true);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
