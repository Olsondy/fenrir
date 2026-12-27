import { expect, it } from "vitest";
import {
  agySkipsPermissions,
  diagnoseWorkerAccess,
  FULL_ACCESS_FLAG,
} from "../src/adapters/access.js";
import { getAdapter } from "../src/adapters/index.js";

const skip = "--dangerously-skip-permissions";

it("reads agy's permission flag in every spelling; the last one wins", () => {
  for (const args of [
    [skip],
    ["-dangerously-skip-permissions"],
    [`${skip}=true`],
    [`${skip}=false`, skip],
  ])
    expect(agySkipsPermissions(args), args.join(" ")).toBe(true);
  for (const args of [
    [],
    ["--sandbox"],
    [`${skip}=false`],
    [skip, `${skip}=0`],
  ])
    expect(agySkipsPermissions(args), args.join(" ")).toBe(false);
});

it("tells agy about denied calls by its launch args, not by its kind", () => {
  const agy = getAdapter("agy");
  expect(agy.limits?.([])).toContain("You cannot run shell commands.");
  expect(agy.limits?.([skip])).toBeUndefined();
});

it("warns a claude or agy worker that has no permissions", () => {
  for (const kind of ["claude", "agy"] as const) {
    expect(diagnoseWorkerAccess(kind, [FULL_ACCESS_FLAG[kind]])?.status).toBe(
      "ok",
    );
    expect(diagnoseWorkerAccess(kind, [])).toMatchObject({
      status: "warn",
      message: expect.stringContaining(FULL_ACCESS_FLAG[kind]),
    });
  }
});

it("does not judge permissions a claude worker sets itself", () => {
  for (const args of [
    ["--allowedTools", "Edit,Bash(npm test:*)"],
    ["--allowed-tools=Edit"],
    ["--permission-mode", "acceptEdits"],
    ["--settings", "worker.json"],
  ])
    expect(diagnoseWorkerAccess("claude", args), args.join(" ")).toBe(
      undefined,
    );
  expect(
    diagnoseWorkerAccess("claude", ["--permission-mode", "bypassPermissions"])
      ?.status,
  ).toBe("ok");
});
