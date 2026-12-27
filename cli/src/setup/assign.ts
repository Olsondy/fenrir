import { parseDocument } from "yaml";
import { type AgentKind, configSchema, HOME_FIELDS } from "../config/index.js";
import { roleArgs } from "./draft.js";

/** Who does what, as chosen by the user; an absent key is left as it is. */
export interface Assignment {
  worker?: AgentKind;
  reviewer?: AgentKind;
  planner?: AgentKind;
}

export interface RoleChange {
  role: string;
  from: AgentKind;
  to: AgentKind;
  launchArgs: string[];
  /** Settings of the previous agent that the new one cannot use. */
  removed: string[];
}

/** Settings whose values belong to one vendor. */
const VENDOR_FIELDS = ["model", "effort", ...Object.values(HOME_FIELDS)];

/**
 * Gives roles of an existing configuration to other agents. A role that changes
 * gets the launch args `fenrir setup` drafts for the new agent, since flags of
 * one vendor mean nothing to another. Comments and other roles stay.
 */
export function assignRoles(
  text: string,
  assignment: Assignment,
  platform: NodeJS.Platform,
): { text: string; changes: RoleChange[]; sameVendor: string[] } {
  const document = parseDocument(text);
  const config = configSchema.parse(document.toJS({ maxAliasCount: 100 }));
  const workers = Object.entries(config.roles)
    .filter(([name, role]) => name === "worker" || role.packet === "worker")
    .map(([name]) => name);
  if (assignment.worker && workers.length === 0)
    throw new Error("The configuration has no worker role.");

  const wanted = new Map<string, { kind: AgentKind; worker: boolean }>();
  const want = (role: string, kind: AgentKind, worker: boolean) => {
    const other = wanted.get(role);
    if (other && other.kind !== kind)
      throw new Error(
        `The role ${role} has two of these tasks, so it cannot be both ${other.kind} and ${kind}. Give each task its own role first.`,
      );
    wanted.set(role, { kind, worker: worker || Boolean(other?.worker) });
  };
  if (assignment.worker)
    for (const name of workers) want(name, assignment.worker, true);
  if (assignment.reviewer) want(config.review.role, assignment.reviewer, false);
  if (assignment.planner) want(config.plan_partner, assignment.planner, false);

  const changes: RoleChange[] = [];
  for (const [name, { kind, worker }] of wanted) {
    const role = config.roles[name];
    if (!role || role.kind === kind) continue;
    const launchArgs = roleArgs(kind, worker, platform);
    const removed = VENDOR_FIELDS.filter((field) =>
      document.hasIn(["roles", name, field]),
    );
    for (const field of removed) document.deleteIn(["roles", name, field]);
    document.setIn(["roles", name, "kind"], kind);
    document.setIn(
      ["roles", name, "launch_args"],
      document.createNode(launchArgs),
    );
    changes.push({
      role: name,
      from: role.kind,
      to: kind,
      launchArgs,
      removed,
    });
  }

  const kindOf = (name: string) =>
    wanted.get(name)?.kind ?? config.roles[name]?.kind;
  const workerKinds = new Set(workers.map(kindOf));
  const sameVendor = [
    ...new Set([config.review.role, config.plan_partner]),
  ].filter((name) => !workers.includes(name) && workerKinds.has(kindOf(name)));
  if (changes.length === 0) return { text, changes, sameVendor };
  const next = document.toString({ lineWidth: 0 });
  configSchema.parse(parseDocument(next).toJS({ maxAliasCount: 100 }));
  return {
    text: text.includes("\r\n") ? next.replace(/\r?\n/g, "\r\n") : next,
    changes,
    sameVendor,
  };
}
