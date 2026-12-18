import { describe, expect, it } from "vitest";
import { validateRegistration } from "./auth";
import { minorToMajorString, parseMajorToMinor } from "./money";
import { isExclusionActive, limitChangeTiming, supportOrganizations } from "./responsibleGaming";
import { SELF_SLOT, isOwnFrame } from "./realtime/slots";

describe("parseMajorToMinor", () => {
  it("converts decimal strings exactly without floating point", () => {
    expect(parseMajorToMinor("0.29", "USD")).toEqual({ ok: true, minor: 29 });
    expect(parseMajorToMinor("1,234.5", "USD")).toEqual({ ok: true, minor: 123450 });
    expect(parseMajorToMinor("19.99", "EUR")).toEqual({ ok: true, minor: 1999 });
    expect(parseMajorToMinor("1500", "JPY")).toEqual({ ok: true, minor: 1500 });
    expect(parseMajorToMinor("007", "USD")).toEqual({ ok: true, minor: 700 });
  });
  it("rejects bad input", () => {
    expect(parseMajorToMinor("", "USD")).toEqual({ ok: false, reason: "empty" });
    expect(parseMajorToMinor("-5", "USD")).toEqual({ ok: false, reason: "format" });
    expect(parseMajorToMinor("1e3", "USD")).toEqual({ ok: false, reason: "format" });
    expect(parseMajorToMinor("1.234", "USD")).toEqual({ ok: false, reason: "precision" });
    expect(parseMajorToMinor("1.5", "JPY")).toEqual({ ok: false, reason: "precision" });
    expect(parseMajorToMinor("99999999999999999", "USD")).toEqual({ ok: false, reason: "range" });
    expect(parseMajorToMinor("5", "XXX")).toEqual({ ok: false, reason: "currency" });
  });
  it("round-trips to a major-unit string", () => {
    expect(minorToMajorString(5, "USD")).toBe("0.05");
    expect(minorToMajorString(123450, "USD")).toBe("1234.50");
    expect(minorToMajorString(1500, "JPY")).toBe("1500");
  });
});

describe("responsible gaming rules", () => {
  it("applies protective changes immediately and delays loosening ones", () => {
    expect(limitChangeTiming(null, 5000)).toBe("immediate");
    expect(limitChangeTiming(5000, 2000)).toBe("immediate");
    expect(limitChangeTiming(5000, 8000)).toBe("delayed");
    expect(limitChangeTiming(5000, null)).toBe("delayed");
    expect(limitChangeTiming(5000, 5000)).toBe("none");
  });
  it("evaluates exclusion expiry", () => {
    const now = Date.parse("2026-01-01T00:00:00Z");
    expect(isExclusionActive(null, now)).toBe(false);
    expect(isExclusionActive({ kind: "self_exclusion", endsAt: null }, now)).toBe(true);
    expect(isExclusionActive({ kind: "cool_off", endsAt: "2026-01-02T00:00:00Z" }, now)).toBe(true);
    expect(isExclusionActive({ kind: "cool_off", endsAt: "2025-12-31T00:00:00Z" }, now)).toBe(false);
  });
  it("ships no support organizations unless configured, and only accepts https URLs", () => {
    expect(supportOrganizations(undefined)).toEqual([]);
    expect(supportOrganizations("not json")).toEqual([]);
    expect(supportOrganizations(JSON.stringify([{ name: "A", url: "https://a.example" }, { name: "B", url: "javascript:alert(1)" }]))).toEqual([
      { name: "A", url: "https://a.example" },
    ]);
  });
});

describe("registration validation", () => {
  it("needs only a valid email and a 10+ character password", () => {
    expect(validateRegistration({ email: "x", password: "short" })).toEqual({ email: "auth.err.email", password: "auth.err.password" });
    expect(validateRegistration({ email: " a@b.co ", password: "0123456789" })).toEqual({});
  });
});

describe("own-frame routing", () => {
  it("treats slot 0xFFFF and the seated slot as self", () => {
    expect(isOwnFrame(SELF_SLOT, null)).toBe(true);
    expect(isOwnFrame(3, 3)).toBe(true);
    expect(isOwnFrame(3, 4)).toBe(false);
    expect(isOwnFrame(0, null)).toBe(false);
  });
});
