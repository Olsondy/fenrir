import { z } from "zod";
import { type NumberSetting, SETTING_RANGES } from "./settings.js";

const rangeOf = (key: NumberSetting) =>
  z.number().int().min(SETTING_RANGES[key].min).max(SETTING_RANGES[key].max);

const nonEmptyString = z.string().trim().min(1, "Provide a non-empty string.");
/** True for C0 control characters and DEL, which a model name never contains. */
export function hasControlCharacter(text: string): boolean {
  return [...text].some((ch) => {
    const code = ch.charCodeAt(0);
    return code < 0x20 || code === 0x7f;
  });
}

export const modelNameSchema = z
  .string()
  .refine((model) => !hasControlCharacter(model), {
    message: "Model names must not contain control characters.",
  })
  .trim()
  .min(1, "Provide a non-empty string.")
  .refine((model) => !model.startsWith("-"), {
    message: "Set model to a model name; it must not start with '-'.",
  });
export const agentKindSchema = z.enum(["claude", "codex", "agy"]);
export type AgentKind = z.infer<typeof agentKindSchema>;
/** The levels the board offers per vendor. The configuration accepts other words too. */
export const EFFORT_LEVELS: Readonly<Record<AgentKind, readonly string[]>> = {
  claude: ["low", "medium", "high", "xhigh", "max"],
  codex: ["low", "medium", "high", "xhigh", "max"],
  agy: ["none", "low", "medium", "high", "xhigh", "max"],
};
export const effortSchema = z
  .string()
  .refine((effort) => /^[a-z][a-z0-9_-]*$/.exec(effort)?.[0] === effort, {
    message:
      "Set effort to a lowercase level starting with a letter, using only letters, digits, '_' or '-' (for example, high).",
  });
export const BUILTIN_ROLE_PACKETS = [
  "plan-partner",
  "worker",
  "reviewer",
] as const;
export type BuiltinRolePacket = (typeof BUILTIN_ROLE_PACKETS)[number];

/** Codex config overrides: `-c k=v`, `-ck=v`, `-c=k=v`, `--config k=v`, `--config=k=v`. */
function codexOverride(args: readonly string[], index: number): string {
  const arg = args[index] ?? "";
  if (arg === "-c" || arg === "--config") return args[index + 1] ?? "";
  return /^(?:--config=|-c=?)(.*)$/.exec(arg)?.[1] ?? "";
}

/** The value Codex launch args give a config key, without quotes; the last one wins. */
export function codexConfigValue(
  args: readonly string[],
  key: string,
): string | undefined {
  let value: string | undefined;
  for (const index of args.keys()) {
    const next = codexConfigValueAt(args, index, key);
    if (next !== undefined) value = next;
  }
  return value;
}

function codexConfigValueAt(
  args: readonly string[],
  index: number,
  key: string,
): string | undefined {
  const override = codexOverride(args, index);
  const equals = override.indexOf("=");
  if (equals > 0 && override.slice(0, equals).trim() === key)
    return override
      .slice(equals + 1)
      .trim()
      .replace(/^(["'])(.*)\1$/, "$2");
  return undefined;
}

function optionInArgs(
  kind: AgentKind,
  args: readonly string[],
  option: string,
  codexKey: string,
  short?: string,
): string | undefined {
  let value: string | undefined;
  for (const [index, arg] of args.entries()) {
    if (arg === option) value = args[index + 1];
    else if (arg.startsWith(`${option}=`)) value = arg.slice(option.length + 1);
    else if (kind === "codex") {
      if (short && arg.startsWith(short))
        value =
          arg === short
            ? args[index + 1]
            : arg.slice(short.length).replace(/^=/, "");
      else if (
        codexKey !== "model" ||
        /^model\s*=/.test(codexOverride(args, index))
      ) {
        const next = codexConfigValueAt(args, index, codexKey);
        if (next !== undefined) value = next;
      }
    }
  }
  return value === "" ? undefined : value;
}

/** The model `launch_args` choose, if any; the last one wins. */
export function modelInArgs(
  kind: AgentKind,
  args: readonly string[],
): string | undefined {
  return optionInArgs(kind, args, "--model", "model", "-m");
}

/** The effort `launch_args` set by an effort option, if any; the last one wins. */
export function effortInArgs(
  kind: AgentKind,
  args: readonly string[],
): string | undefined {
  return optionInArgs(kind, args, "--effort", "model_reasoning_effort");
}

/** Launch args that set effort, including an option with no value. */
export function setsEffort(kind: AgentKind, args: readonly string[]): boolean {
  return args.some(
    (arg, index) =>
      arg === "--effort" ||
      arg.startsWith("--effort=") ||
      (kind === "codex" &&
        codexConfigValueAt(args, index, "model_reasoning_effort") !==
          undefined),
  );
}

/** The configured effort to record, including a level supplied in launch args. */
export function configuredEffort(
  kind: AgentKind,
  settings: { effort?: string; launch_args: readonly string[] },
): string | undefined {
  return settings.effort ?? effortInArgs(kind, settings.launch_args);
}

/** The model chosen for a host turn, including one supplied in launch args. */
export function configuredModel(
  kind: AgentKind,
  settings: { model?: string; launch_args: readonly string[] },
): string | undefined {
  return settings.model ?? modelInArgs(kind, settings.launch_args);
}

/** An agy model whose final suffix sets an effort level. */
export function effortInModel(
  kind: AgentKind,
  model: string | undefined,
): { family: string; effort: string } | null {
  if (kind !== "agy" || model === undefined) return null;
  const suffix = model.lastIndexOf("-");
  const family = model.slice(0, suffix);
  const effort = model.slice(suffix + 1);
  return suffix > 0 && EFFORT_LEVELS.agy.includes(effort)
    ? { family, effort }
    : null;
}

/**
 * An agent CLI's own directory. Checked for any system here, since a shared
 * file may name another system's path; resolveHomePath decides for this one.
 */
const homePathSchema = z
  .string()
  .refine(
    (path) =>
      !path.includes("\0") &&
      /^(?:~[\\/][^\\/]|\/|[A-Za-z]:[\\/]|\\\\[^\\])/.test(path),
    "Use a path that starts with ~/ or an absolute path.",
  );

/** Launch args that already choose a model; `model` must not be set twice. */
export function setsModel(kind: AgentKind, args: readonly string[]): boolean {
  return args.some((arg, index) => {
    const flag = arg.split("=")[0];
    if (flag === "--model") return true;
    if (kind !== "codex") return false;
    // `-m x`, `-m=x` and `-mx` all set the model.
    const short = flag?.startsWith("-m") === true && !flag.startsWith("--");
    return short || /^model\s*=/.test(codexOverride(args, index));
  });
}

const roleSchema = z
  .strictObject({
    packet: z.enum(BUILTIN_ROLE_PACKETS).optional(),
    instructions: nonEmptyString.optional(),
    kind: agentKindSchema,
    /** The directory the vendor's CLI runs with; without it the CLI's default. */
    codex_home: homePathSchema.optional(),
    claude_config_dir: homePathSchema.optional(),
    home: z
      .undefined({
        error:
          "home and ~/.fenrir/homes.yaml are no longer used. Write the directory here: codex_home (codex) or claude_config_dir (claude).",
      })
      .optional(),
    /** Passed as the vendor's model flag; without it the vendor default applies. */
    model: modelNameSchema.optional(),
    effort: effortSchema.optional(),
    launch_args: z.array(z.string()).default([]),
  })
  .superRefine((role, context) => {
    for (const [kind, field] of [
      ["codex", "codex_home"],
      ["claude", "claude_config_dir"],
    ] as const)
      if (role.kind !== kind && role[field] !== undefined)
        context.addIssue({
          code: "custom",
          path: [field],
          message: `${field} is for ${kind} roles; this role is ${role.kind}. Remove it.`,
        });
    if ((role.packet === undefined) === (role.instructions === undefined)) {
      context.addIssue({
        code: "custom",
        message:
          "Set either packet (plan-partner, worker or reviewer) or instructions (a project file), not both.",
      });
    }
    if (role.model !== undefined && setsModel(role.kind, role.launch_args)) {
      context.addIssue({
        code: "custom",
        path: ["launch_args"],
        message:
          "The model is set both in model and in launch_args. Keep it in model and remove the model flag from launch_args.",
      });
    }
    if (role.effort !== undefined) {
      if (setsEffort(role.kind, role.launch_args)) {
        context.addIssue({
          code: "custom",
          path: ["launch_args"],
          message:
            "The effort is set both in effort and in launch_args. Keep it in effort and remove the effort option from launch_args.",
        });
      }
      if (
        effortInModel(role.kind, role.model) ||
        effortInModel(role.kind, modelInArgs(role.kind, role.launch_args))
      ) {
        context.addIssue({
          code: "custom",
          path: ["effort"],
          message:
            "The model's name already sets the effort level. Remove effort or choose a model without an effort suffix.",
        });
      }
    }
  });

/** Claude Code flags that turn its permission checks off; a managed host never runs with them. */
export function bypassesPermissions(args: readonly string[]): boolean {
  return args.some(
    (arg, index) =>
      /^--(?:allow-)?dangerously-skip-permissions(?:=|$)/.test(arg) ||
      /^--permission-mode=bypassPermissions$/.test(arg) ||
      (arg === "--permission-mode" && args[index + 1] === "bypassPermissions"),
  );
}

/** The managed host (ADR 0009). Without this section the user's conversation is the host. */
const hostSchema = z
  .strictObject({
    kind: z.literal("claude", {
      error: "Only claude can be a managed host.",
    }),
    model: modelNameSchema.optional(),
    effort: effortSchema.optional(),
    /** The host's permissions; fenrir adds none. */
    launch_args: z.array(z.string()),
    /** Turns before fenrir stops and asks; `fenrir host resume` allows as many again. */
    max_turns: rangeOf("host.max_turns").default(30),
    /** Managed hosts that may stay open at the same time. */
    max_open: rangeOf("host.max_open").default(1),
  })
  .superRefine((host, context) => {
    if (bypassesPermissions(host.launch_args)) {
      context.addIssue({
        code: "custom",
        path: ["launch_args"],
        message:
          "A managed host must not bypass permissions. Allow the commands it needs with --allowedTools.",
      });
    }
    if (host.model !== undefined && setsModel(host.kind, host.launch_args)) {
      context.addIssue({
        code: "custom",
        path: ["launch_args"],
        message:
          "The model is set both in model and in launch_args. Keep it in model and remove the model flag from launch_args.",
      });
    }
    if (host.effort !== undefined && setsEffort(host.kind, host.launch_args)) {
      context.addIssue({
        code: "custom",
        path: ["launch_args"],
        message:
          "The effort is set both in effort and in launch_args. Keep it in effort and remove the effort option from launch_args.",
      });
    }
  });
export type HostConfig = z.infer<typeof hostSchema>;

const agentSchema = (kind: AgentKind) =>
  z.strictObject({
    command: nonEmptyString.default(kind),
    models: z.array(modelNameSchema).default([]),
  });
const verificationCommand = z.union([
  nonEmptyString,
  z.array(nonEmptyString).min(1, "Provide at least one verification command."),
]);

export const configSchema = z
  .strictObject({
    roles: z
      .record(nonEmptyString, roleSchema)
      .refine((roles) => Object.keys(roles).length > 0, {
        message: "Define at least one named role with instructions and kind.",
      }),
    plan_partner: nonEmptyString,
    host: hostSchema.optional(),
    sub_tickets: z
      .strictObject({
        max_parallel: rangeOf("sub_tickets.max_parallel").default(2),
        max_count: rangeOf("sub_tickets.max_count").default(4),
      })
      .prefault({}),
    board: z
      .strictObject({ auto_start: z.boolean().default(true) })
      .prefault({}),
    review: z.strictObject({
      role: nonEmptyString,
      max_cycles: z
        .number()
        .int()
        .min(1, "Set max_cycles to 1 or 2.")
        .max(2, "Set max_cycles to 1 or 2."),
    }),
    verification: z.record(nonEmptyString, verificationCommand).default({}),
    // Removed: whether .fenrir/ is committed is the project's decision.
    runs: z
      .never({
        error:
          "The runs section was removed; fenrir no longer decides what Git tracks. Delete it and choose in your project's .gitignore.",
      })
      .optional(),
    skills: z
      .strictObject({
        optional: z
          .array(
            z.strictObject({
              name: nonEmptyString,
              source: nonEmptyString,
              fallback: nonEmptyString,
            }),
          )
          .default([]),
      })
      .prefault({}),
    agents: z
      .strictObject({
        claude: agentSchema("claude").default({
          command: "claude",
          models: [],
        }),
        codex: agentSchema("codex").default({ command: "codex", models: [] }),
        agy: agentSchema("agy").default({ command: "agy", models: [] }),
      })
      .prefault({}),
  })
  .superRefine((config, context) => {
    for (const [role, path] of [
      [config.plan_partner, ["plan_partner"]],
      [config.review.role, ["review", "role"]],
    ] as const) {
      if (!Object.hasOwn(config.roles, role)) {
        context.addIssue({
          code: "custom",
          path: [...path],
          message: `Define this role in roles or choose an existing role: ${Object.keys(config.roles).join(", ")}.`,
        });
      }
    }
  });

export type RoleConfig =
  | {
      packet: BuiltinRolePacket;
      instructions?: never;
      kind: AgentKind;
      codex_home?: string;
      claude_config_dir?: string;
      home?: never;
      model?: string;
      effort?: string;
      launch_args: string[];
    }
  | {
      instructions: string;
      packet?: never;
      kind: AgentKind;
      codex_home?: string;
      claude_config_dir?: string;
      home?: never;
      model?: string;
      effort?: string;
      launch_args: string[];
    };
export type FenrirConfig = Omit<z.infer<typeof configSchema>, "roles"> & {
  roles: Record<string, RoleConfig>;
};
