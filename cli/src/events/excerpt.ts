/** Characters of a handed-over text kept in the event log; the whole text stays in its file. */
export const excerptLimit = 1000;

/** The start of a text and its full length. */
export function excerptOf(text: string): { excerpt: string; chars: number } {
  let end = Math.min(text.length, excerptLimit);
  const last = text.charCodeAt(end - 1);
  // Never cut between the two halves of a surrogate pair.
  if (end < text.length && last >= 0xd800 && last <= 0xdbff) end--;
  return { excerpt: text.slice(0, end), chars: text.length };
}
