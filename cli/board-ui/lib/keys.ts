/** Elements that use Space themselves: typing, buttons, links and dialogs. */
const OWNS_SPACE =
  'input, select, textarea, button, a[href], [role="button"], [role="link"], [role="dialog"], [contenteditable=""], [contenteditable="true"]';

/** Whether a Space press belongs to the focused element rather than the page shortcut. */
export function spaceOwnedByTarget(
  target: { closest?: (selector: string) => unknown } | null,
  defaultPrevented: boolean,
): boolean {
  return defaultPrevented || Boolean(target?.closest?.(OWNS_SPACE));
}
