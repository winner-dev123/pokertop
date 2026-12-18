/**
 * Money is always represented as an integer count of the currency's minor unit
 * (e.g. cents). Floating-point arithmetic is never used for balances.
 *
 * NOTE: the minor-unit exponent used on the wire with Evenbeter is provider-defined
 * and must be confirmed per currency during integration (see docs/EVENBETER.md).
 */

export interface CurrencyDefinition {
  /** ISO 4217 code */
  code: string;
  /** Number of decimal digits in the minor unit (USD = 2 → cents). */
  minorUnitExponent: number;
}

/**
 * Currencies the platform *knows how to represent*. Whether a currency is
 * *enabled* for real money is a runtime configuration decision (provider support,
 * payment rails, jurisdiction) — see `ENABLED_CURRENCIES` env on the API.
 */
export const CURRENCIES: Readonly<Record<string, CurrencyDefinition>> = Object.freeze({
  USD: { code: "USD", minorUnitExponent: 2 },
  EUR: { code: "EUR", minorUnitExponent: 2 },
  GBP: { code: "GBP", minorUnitExponent: 2 },
  CAD: { code: "CAD", minorUnitExponent: 2 },
  AUD: { code: "AUD", minorUnitExponent: 2 },
  BRL: { code: "BRL", minorUnitExponent: 2 },
  JPY: { code: "JPY", minorUnitExponent: 0 },
});

export function getCurrency(code: string): CurrencyDefinition {
  const def = CURRENCIES[code];
  if (!def) throw new RangeError(`Unsupported currency: ${code}`);
  return def;
}

export function isKnownCurrency(code: unknown): code is string {
  return typeof code === "string" && Object.prototype.hasOwnProperty.call(CURRENCIES, code);
}

/** True for a finite, safe, non-negative integer amount in minor units. */
export function isValidMinorAmount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function assertMinorAmount(value: unknown, label = "amount"): asserts value is number {
  if (!isValidMinorAmount(value)) {
    throw new RangeError(`${label} must be a non-negative safe integer in minor units`);
  }
}

/** Add two minor-unit amounts, refusing to exceed the safe-integer range. */
export function addMinor(a: number, b: number): number {
  const r = a + b;
  if (!Number.isSafeInteger(r)) throw new RangeError("Amount overflow");
  return r;
}

/**
 * Format an amount for display. Uses Intl for locale-aware grouping and symbols;
 * converts via string arithmetic so no binary floating-point rounding leaks in.
 */
export function formatMinor(amount: number, currency: string, locale = "en-US"): string {
  const { minorUnitExponent } = getCurrency(currency);
  const negative = amount < 0;
  const abs = Math.abs(amount).toString().padStart(minorUnitExponent + 1, "0");
  const major = minorUnitExponent === 0 ? abs : abs.slice(0, -minorUnitExponent);
  const minor = minorUnitExponent === 0 ? "" : abs.slice(-minorUnitExponent);
  const decimalString = `${negative ? "-" : ""}${major}${minor ? "." + minor : ""}`;
  // Intl.NumberFormat accepts decimal strings in modern runtimes (exact, no float conversion).
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency,
    minimumFractionDigits: minorUnitExponent,
    maximumFractionDigits: minorUnitExponent,
  }).format(decimalString as unknown as number);
}
