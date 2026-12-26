import {
  type NumberSetting,
  SETTING_RANGES,
} from "../../src/config/settings.js";

/** A whole number inside the setting's range, or null. */
export function parseSetting(key: NumberSetting, raw: string): number | null {
  const text = raw.trim();
  const { min, max } = SETTING_RANGES[key];
  const value = Number(text);
  return /^\d+$/.test(text) && value >= min && value <= max ? value : null;
}

/** A list this long in one argument is shown with one entry per line. */
const LONG_ARG = 60;

/** Launch args as lines: a value sits under its option, a long list is broken at its commas. */
export function argLines(
  args: readonly string[],
): { text: string; nested: boolean }[] {
  return args.flatMap((arg) => {
    const nested = !arg.startsWith("-");
    // A comma inside brackets or quotes belongs to one entry.
    const parts =
      arg.length > LONG_ARG && !/["'{]/.test(arg)
        ? arg.split(/(?<=,)(?![^(]*\))/)
        : [arg];
    return parts.map((text) => ({ text, nested }));
  });
}
