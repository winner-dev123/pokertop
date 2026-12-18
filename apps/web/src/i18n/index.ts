import { en, type MessageKey } from "./en";

export type { MessageKey };
export type Locale = "en";

const dictionaries: Record<Locale, Record<MessageKey, string>> = { en };
let current: Locale = "en";

export function setLocale(l: Locale): void {
  current = l;
}

/** Translate `key`, interpolating `{name}` placeholders from `vars`. */
export function t(key: MessageKey, vars?: Record<string, string | number>): string {
  const s = dictionaries[current][key] ?? en[key] ?? key;
  if (!vars) return s;
  return s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
}
