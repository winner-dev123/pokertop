import { describe, expect, it } from "vitest";
import { canonicalJson, hexDigestEquals, sha256Hex } from "../src/common/crypto.js";
import { loadConfig } from "../src/config/config.js";
import { sessionSignaturePayload } from "../src/evenbeter/evenbeter.contract.js";
import { buildSessionRequest, validateRedirectUrl } from "../src/evenbeter/session.service.js";
import { PairingService, PAIRING_TTL_MS } from "../src/pairing/pairing.service.js";
import { TokenBucket } from "../src/realtime/token-bucket.js";
import { testConfig } from "./helpers.js";

describe("crypto helpers", () => {
  it("compares digests in a case-insensitive, length-safe way", () => {
    const d = sha256Hex("abc");
    expect(hexDigestEquals(d, d.toUpperCase())).toBe(true);
    expect(hexDigestEquals(d, d.slice(0, -1))).toBe(false);
    expect(hexDigestEquals(d, "zz")).toBe(false);
  });
  it("canonical JSON is key-order independent", () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: 3 } })).toBe(canonicalJson({ a: { c: 3, d: 2 }, b: 1 }));
  });
});

describe("Evenbeter session request", () => {
  const cfg = testConfig({
    EVENBETER_BASE_URL: "https://provider.example/", EVENBETER_CLIENT_ID: "client 1",
    EVENBETER_SECRET_KEY: "s3cret", EVENBETER_AUTH_TYPE: "internal",
  }).evenbeter;

  it("builds the documented path and signs with the secret (assumed canonicalization)", () => {
    const req = buildSessionRequest(cfg, { id: "u-1", nickname: "Ace", currency: "USD" });
    expect(req.url).toBe("https://provider.example/api/web/v2/app/users/u-1/session?clientId=client%201");
    expect(req.params).toEqual({ userId: "u-1", nick: "Ace", lang: "en", currency: "USD", authType: "internal" });
    // keys sorted: authType, currency, lang, nick, userId
    expect(sessionSignaturePayload(req.params as any, "s3cret")).toBe("internalUSDenAceu-1s3cret");
    expect(req.sign).toBe(sha256Hex("internalUSDenAceu-1s3cret"));
    // TODO(integration): add the official Evenbeter test vector here once received.
  });

  it("only allows https redirects to allowlisted hosts", () => {
    const hosts = ["play.provider.example"];
    expect(validateRedirectUrl("https://play.provider.example/x?t=1", hosts)).toBe("https://play.provider.example/x?t=1");
    expect(validateRedirectUrl("http://play.provider.example/x", hosts)).toBeNull();
    expect(validateRedirectUrl("https://evil.example/x", hosts)).toBeNull();
    expect(validateRedirectUrl("javascript:alert(1)", hosts)).toBeNull();
    expect(validateRedirectUrl(42, hosts)).toBeNull();
  });
});

describe("config guards", () => {
  const prod = { NODE_ENV: "production", DATABASE_URL: "postgres://x", AUTH_JWT_SECRET: "y".repeat(40), SMTP_URL: "smtp://mail.example:587" };
  it("boots in production without SMTP (mail disabled, no dev outbox)", async () => {
    const config = loadConfig({ ...prod, SMTP_URL: "" });
    const { Mailer } = await import("../src/mail/mailer.js");
    const mailer = new Mailer(config);
    expect(mailer.usesOutbox).toBe(false);
    await mailer.send({ to: "a@b.example", subject: "s", text: "t", html: "h", link: "https://x/reset?token=secret" });
    expect(mailer.messages()).toEqual([]);
  });
  it("refuses dev guest login in production", () => {
    expect(() => loadConfig({ ...prod, AUTH_DEV_GUEST: "true" })).toThrow(/AUTH_DEV_GUEST/);
  });
  it("requires a provider IP allowlist in production", () => {
    expect(() => loadConfig({ ...prod, EVENBETER_SEAMLESS_KEY: "k" })).toThrow(/ALLOWED_IPS/);
  });
  it("rejects short JWT secrets and unknown currencies", () => {
    expect(() => loadConfig({ ...prod, AUTH_JWT_SECRET: "short" })).toThrow(/32/);
    expect(() => loadConfig({ ...prod, ENABLED_CURRENCIES: "USD,XXX" })).toThrow(/XXX/);
  });
});

describe("PairingService", () => {
  it("issues single-use, expiring tokens and invalidates older codes", () => {
    const s = new PairingService();
    let t = 1_000;
    s.now = () => t;
    const who = { id: "p1", nickname: "Ace" };
    const a = s.create(who);
    const b = s.create(who); // supersedes a
    expect(s.consume(a.pairingToken)).toBeNull();
    expect(s.consume(b.pairingToken)).toEqual({ playerId: "p1", nickname: "Ace" });
    expect(s.consume(b.pairingToken)).toBeNull();
    const c = s.create(who);
    t += PAIRING_TTL_MS + 1;
    expect(s.consume(c.pairingToken)).toBeNull();
    s.onModuleDestroy();
  });
});

describe("TokenBucket", () => {
  it("allows a burst then the sustained rate", () => {
    let t = 0;
    const b = new TokenBucket(5, 10, () => t);
    expect(Array.from({ length: 8 }, () => b.take()).filter(Boolean).length).toBe(5);
    t += 500; // +5 tokens
    expect(Array.from({ length: 8 }, () => b.take()).filter(Boolean).length).toBe(5);
  });
});
