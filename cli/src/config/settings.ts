/** The numbers the board may change, with the range the configuration accepts. */
export const SETTING_RANGES = {
  "host.max_open": { min: 1, max: 10 },
  "host.max_turns": { min: 1, max: 500 },
  "sub_tickets.max_parallel": { min: 1, max: 10 },
  "sub_tickets.max_count": { min: 1, max: 20 },
  "review.max_cycles": { min: 1, max: 2 },
} as const;

export type NumberSetting = keyof typeof SETTING_RANGES;
export type SettingKey = NumberSetting | "board.auto_start";
export type SettingsChange = Partial<Record<SettingKey, number | boolean>>;

/** Everything outside roles and homes that the board may write (ADR 0007). */
export const SETTING_KEYS: readonly SettingKey[] = [
  ...(Object.keys(SETTING_RANGES) as NumberSetting[]),
  "board.auto_start",
];
