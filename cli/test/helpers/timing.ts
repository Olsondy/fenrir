/** Budget for one test or hook; every wait inside a test derives from it. */
export const testTimeoutMs = 30_000;
export const hookTimeoutMs = 30_000;

/** A wait strictly below the test budget: `within(0.5)` is 15 000 ms. Throws unless 0 < fraction < 1. */
export function within(fraction: number): number {
  if (!(fraction > 0 && fraction < 1)) {
    throw new RangeError("Wait fraction must be strictly between 0 and 1.");
  }
  return testTimeoutMs * fraction;
}

/** Same, in whole seconds (at least 1) as a string, for `fenrir watch --timeout`. */
export function withinSeconds(fraction: number): string {
  // Never "0": `watch --timeout 0` means "check once", not "wait briefly".
  return String(Math.max(1, Math.floor(within(fraction) / 1000)));
}

/**
 * Live vendor smoke tests (opt-in, never in CI) make real inference calls,
 * which can take minutes; they set their own budget instead of the default.
 */
export const liveCallTimeoutMs = 120_000;
export const liveTestTimeoutMs = 2 * liveCallTimeoutMs + 20_000;
