import { type RunLevel, runLevelSchema } from "../events/schema.js";

export function parseLevel(value: string): RunLevel {
  const parsed = runLevelSchema.safeParse(value);
  if (!parsed.success)
    throw new Error(`Invalid level "${value}". Use light or full.`);
  return parsed.data;
}
