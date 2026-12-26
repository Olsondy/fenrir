import type { Translate } from "./i18n.js";
export function dur(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "–";
  const sec = Math.round(ms / 1000),
    m = Math.floor(sec / 60),
    hr = Math.floor(m / 60);
  return hr
    ? `${hr}h ${m % 60}m`
    : m
      ? `${m}m ${String(sec % 60).padStart(2, "0")}s`
      : `${sec}s`;
}
export function clock(iso: string): string {
  return new Date(iso).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}
export function hourMinute(iso: string): string {
  return new Date(iso).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}
/** A date and time to the minute, for when a static export was taken. */
export function stamp(iso: string): string {
  return new Date(iso).toLocaleString([], {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}
export function short(text: string, n: number): string {
  return text.length > n ? `${text.slice(0, n - 1)}…` : text;
}
export function fit(text: string, units: number): string {
  let used = 0,
    out = "";
  for (const ch of text) {
    const width = (ch.codePointAt(0) ?? 0) > 0x2e7f ? 2 : 1;
    if (used + width > units - 1) return `${out}…`;
    out += ch;
    used += width;
  }
  return out;
}
/** A role's name; the user and the host have a name of their own in each language. */
export function ownerName(owner: string, t: Translate): string {
  return owner === "user" || owner === "host" ? t(`owner.${owner}`) : owner;
}
/** Colors that no status has, so that a role is not taken for one. */
const roleHues = ["#c08457", "#f783ac", "#da77f2", "#22b8cf", "#94d82d"];
const roleOrder = ["worker", "planner", "reviewer"];
/** A role's color, the same on every page and in every run. */
export function roleHue(role: string): string {
  const known = roleOrder.indexOf(role),
    index =
      known >= 0
        ? known
        : [...role].reduce((sum, char) => sum + (char.codePointAt(0) ?? 0), 0);
  return roleHues[index % roleHues.length] ?? "";
}
export function ago(iso: string | null, now: number, tr: Translate): string {
  if (!iso) return "–";
  const d = (now - Date.parse(iso)) / 1000;
  if (d < 60) return tr("ago.now");
  if (d < 3600) return tr("ago.m", { n: Math.floor(d / 60) });
  if (d < 86400) return tr("ago.h", { n: Math.floor(d / 3600) });
  return tr("ago.d", { n: Math.floor(d / 86400) });
}
export function tokens(n: number): string {
  return n >= 1e6
    ? `${(n / 1e6).toFixed(1)}M`
    : n >= 1e3
      ? `${Math.round(n / 1e3)}k`
      : String(n);
}
export function money(cost: { amount: number; currency: string }): string {
  return cost.currency === "USD"
    ? `$${cost.amount.toFixed(2)}`
    : `${cost.amount.toFixed(2)} ${cost.currency}`;
}
export function tidy(text: string): string {
  const parts = text.split(/[\\/]/);
  if (parts.length <= 3) return text;
  const match = /[\\/]/.exec(text);
  return `…/${parts.slice(-2).join(match?.[0] ?? "/")}`;
}
export function tidyPaths(text: string): string {
  return text.replace(
    // A URL ("scheme://…" up to whitespace, a quote or "<") is consumed whole by the first
    // alternative and returned as is, so the path alternative never starts inside one.
    // A path starts only after whitespace, a quote, "=", "(", "[", "<", "," or ";".
    /([A-Za-z][\w+.-]*:\/\/[^\s"'<>]*)|(?<![^\s"'=([<,;])(?:(?:[A-Za-z]:[\\/]|\\|\/)(?:[^\s\\/"'<>|]+[\\/]){2,}[^\s\\/"'<>|]+|(?:[^\s\\/"'<>|:]+[\\/]){2,}[^\s\\/"'<>|:]+)/g,
    (match, url: string | undefined) => url ?? tidy(match),
  );
}
export function githubUrl(url: string | null | undefined): string | null {
  return url?.startsWith("https://github.com/") ? url : null;
}
/** The address of a repository named `owner/name`; null for anything else. */
export function repoUrl(repo: string | null): string | null {
  return repo && /^[\w.-]+\/[\w.-]+$/.test(repo)
    ? `https://github.com/${repo}`
    : null;
}

/** "↑in ↓out" with a dash for a count the vendor did not report (never a stand-in 0). */
export function usagePair(usage: {
  input_tokens?: number | undefined;
  output_tokens?: number | undefined;
}): string {
  const count = (n: number | undefined) => (n === undefined ? "–" : tokens(n));
  return `↑${count(usage.input_tokens)} ↓${count(usage.output_tokens)}`;
}
