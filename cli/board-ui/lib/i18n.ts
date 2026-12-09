import { createContext } from "preact";
import { useContext } from "preact/hooks";
import { BOARD_STRINGS } from "../../src/board/strings.js";
export type Lang = keyof typeof BOARD_STRINGS;
export type Translate = (
  key: string,
  vars?: Record<string, string | number>,
) => string;
export function translator(lang: Lang): Translate {
  return (key, vars) => {
    let text = (BOARD_STRINGS[lang] as Record<string, string>)[key] ?? key;
    for (const [k, v] of Object.entries(vars ?? {}))
      text = text.split(`{${k}}`).join(String(v));
    return text;
  };
}
export function labels(lang: Lang, prefix: string): Record<string, string> {
  const t = translator(lang);
  return new Proxy({}, { get: (_, key) => t(`${prefix}.${String(key)}`) });
}
export function initialLang(): Lang {
  try {
    const stored = localStorage.getItem("fenrir-board-lang");
    if (stored === "en" || stored === "zh") return stored;
  } catch {
    /* Storage is optional. */
  }
  try {
    for (const item of navigator.languages?.length
      ? navigator.languages
      : [navigator.language || "en"]) {
      const lang = item.toLowerCase().split("-")[0];
      if (lang === "en" || lang === "zh") return lang;
    }
  } catch {
    /* Navigator is optional. */
  }
  return "en";
}
export function storeLang(lang: Lang): void {
  try {
    localStorage.setItem("fenrir-board-lang", lang);
  } catch {
    /* Storage is optional. */
  }
}
export const I18n = createContext<{
  lang: Lang;
  t: Translate;
  setLang: (l: Lang) => void;
}>({ lang: "en", t: translator("en"), setLang: () => {} });
export function useT(): Translate {
  return useContext(I18n).t;
}
