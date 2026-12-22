import { z } from "zod";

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
    const override = codexOverride(args, index);
    const equals = override.indexOf("=");
    if (equals > 0 && override.slice(0, equals).trim() === key)
      value = override
        .slice(equals + 1)
        .trim()
        .replace(/^(["'])(.*)\1$/, "$2");
  }
  return value;
}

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
    /** Passed as the vendor's model flag; without it the vendor default applies. */
    model: modelNameSchema.optional(),
    launch_args: z.array(z.string()).default([]),
  })
  .superRefine((role, context) => {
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
    /** The host's permissions; fenrir adds none. */
    launch_args: z.array(z.string()),
    /** Turns before fenrir stops and asks; `fenrir host resume` allows as many again. */
    max_turns: z.number().int().min(1).max(500).default(30),
    /** Managed hosts that may stay open at the same time. */
    max_open: z.number().int().min(1).max(10).default(1),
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
    review: z.strictObject({
      role: nonEmptyString,
      max_cycles: z
        .number()
        .int()
        .min(1, "Set max_cycles to 1 or 2.")
        .max(
          2,
          "Lite mode supports at most 2 review cycles; set max_cycles to 1 or 2.",
        ),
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
      model?: string;
      launch_args: string[];
    }
  | {
      instructions: string;
      packet?: never;
      kind: AgentKind;
      model?: string;
      launch_args: string[];
    };
export type FenrirConfig = Omit<z.infer<typeof configSchema>, "roles"> & {
  roles: Record<string, RoleConfig>;
};
