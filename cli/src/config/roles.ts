import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { projectFile } from "../run/store.js";
import { bundledSkillDir } from "../skills/paths.js";
import {
  BUILTIN_ROLE_PACKETS,
  type BuiltinRolePacket,
  type FenrirConfig,
} from "./schema.js";

export type ResolvedRole =
  | { source: "packet"; packet: BuiltinRolePacket; filePath: string }
  | { source: "project"; filePath: string };

export function resolveRoleFile(
  root: string,
  role: FenrirConfig["roles"][string],
): ResolvedRole {
  if ("packet" in role && role.packet !== undefined)
    return {
      source: "packet",
      packet: role.packet,
      filePath: join(bundledSkillDir("fenrir"), "roles", `${role.packet}.md`),
    };
  if (role.instructions === undefined)
    throw new Error("Role must define packet or instructions.");
  return { source: "project", filePath: projectFile(root, role.instructions) };
}

export async function readRoleInstructions(
  root: string,
  role: FenrirConfig["roles"][string],
): Promise<string> {
  return readFile(resolveRoleFile(root, role).filePath, "utf8");
}

export function shadowedPacket(filePath: string): BuiltinRolePacket | null {
  const name = basename(filePath, ".md");
  return (BUILTIN_ROLE_PACKETS as readonly string[]).includes(name)
    ? (name as BuiltinRolePacket)
    : null;
}
