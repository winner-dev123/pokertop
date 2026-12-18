import { getCurrency, isKnownCurrency } from "@pokertop/shared";

export type ParseResult = { ok: true; minor: number } | { ok: false; reason: "empty" | "format" | "precision" | "range" | "currency" };

/**
 * Parse a user-typed amount in MAJOR units (e.g. "12.50") into integer MINOR units
 * using only string arithmetic — no floating point is involved, so "0.1" + "0.2"
 * style errors can't occur. Grouping commas/spaces are ignored; "." is the decimal mark.
 */
export function parseMajorToMinor(input: string, currency: string): ParseResult {
  if (!isKnownCurrency(currency)) return { ok: false, reason: "currency" };
  const exp = getCurrency(currency).minorUnitExponent;
  const s = input.trim().replace(/[\s,_]/g, "");
  if (!s) return { ok: false, reason: "empty" };
  const m = /^(\d+)(?:\.(\d*))?$/.exec(s);
  if (!m) return { ok: false, reason: "format" };
  const major = m[1]!.replace(/^0+(?=\d)/, "");
  const frac = m[2] ?? "";
  if (frac.length > exp) return { ok: false, reason: "precision" };
  const digits = major + frac.padEnd(exp, "0");
  if (digits.replace(/^0+/, "").length > 15) return { ok: false, reason: "range" };
  const minor = Number(digits);
  if (!Number.isSafeInteger(minor)) return { ok: false, reason: "range" };
  return { ok: true, minor };
}

/** Integer minor units → plain decimal string in major units (for prefilling inputs). */
export function minorToMajorString(minor: number, currency: string): string {
  const exp = isKnownCurrency(currency) ? getCurrency(currency).minorUnitExponent : 2;
  if (exp === 0) return String(minor);
  const abs = Math.abs(minor).toString().padStart(exp + 1, "0");
  return `${minor < 0 ? "-" : ""}${abs.slice(0, -exp)}.${abs.slice(-exp)}`;
}
