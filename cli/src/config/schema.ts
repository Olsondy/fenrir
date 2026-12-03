import { z } from "zod";

const nonEmptyString = z.string().trim().min(1, "Provide a non-empty string.");
export const agentKindSchema = z.enum(["claude", "codex", "agy"]);
export type AgentKind = z.infer<typeof agentKindSchema>;

const roleSchema = z.strictObject({
  instructions: nonEmptyString,
  kind: agentKindSchema,
  launch_args: z.array(z.string()).default([]),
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

export type FenrirConfig = z.infer<typeof configSchema>;
