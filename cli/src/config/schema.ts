import { z } from "zod";

const nonEmptyString = z.string().trim().min(1, "Provide a non-empty string.");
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

/** Launch args that already choose a model; `model` must not be set twice. */
function setsModel(kind: AgentKind, args: readonly string[]): boolean {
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
    model: nonEmptyString
      .refine((model) => !model.startsWith("-"), {
        message: "Set model to a model name; it must not start with '-'.",
      })
      .optional(),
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

const agentSchema = z.strictObject({ command: nonEmptyString });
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
        claude: agentSchema.default({ command: "claude" }),
        codex: agentSchema.default({ command: "codex" }),
        agy: agentSchema.default({ command: "agy" }),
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
