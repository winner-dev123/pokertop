import type { INestApplication } from "@nestjs/common";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { nicknameFromEmail, normalizeEmail } from "../src/accounts/accounts.service.js";
import { hashPassword, verifyPassword } from "../src/accounts/password.js";
import { Database } from "../src/db/database.js";
import { NICKNAME } from "../src/players/players.service.js";
import { resetDatabase, startApp, TEST_DB, testConfig } from "./helpers.js";

describe("account helpers", () => {
  it("normalizes emails", () => {
    expect(normalizeEmail("  Ace@Example.COM ")).toBe("ace@example.com");
    expect(normalizeEmail("not-an-email")).toBeNull();
    expect(normalizeEmail(42)).toBeNull();
  });
  it("derives a valid nickname from the email", () => {
    expect(nicknameFromEmail("alex.p@example.com")).toBe("alexp");
    expect(nicknameFromEmail("jo_ann-99@example.com")).toBe("jo_ann-99");
    expect(nicknameFromEmail("a@example.com", () => 0.0042)).toBe("Player0042"); // too short
    expect(nicknameFromEmail("中文@example.com", () => 0.5)).toBe("Player5000");
    expect(NICKNAME.test(nicknameFromEmail("averyveryverylongemailname1234@example.com"))).toBe(true);
  });
  it("hashes passwords with scrypt and verifies them", async () => {
    const h = await hashPassword("correct horse battery");
    expect(h.startsWith("scrypt$65536$8$1$")).toBe(true);
    expect(await verifyPassword("correct horse battery", h)).toBe(true);
    expect(await verifyPassword("wrong horse battery", h)).toBe(false);
  });
});

if (!TEST_DB) console.warn("[skip] TEST_DATABASE_URL not set — account integration tests skipped");

describe.skipIf(!TEST_DB)("Email + password accounts", () => {
  let app: INestApplication;
  let base: string;

  async function post(path: string, body: unknown) {
    const r = await fetch(`${base}${path}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
    return { status: r.status, body: (await r.json().catch(() => null)) as any };
  }
  async function outbox(): Promise<{ to: string; subject: string; link?: string }[]> {
    return ((await (await fetch(`${base}/dev/outbox`)).json()) as any).messages;
  }
  const tokenFrom = (link: string) => new URL(link).searchParams.get("token")!;
  const PASSWORD = "a-long-enough-password";
  const me = (token: string) => fetch(`${base}/me`, { headers: { authorization: `Bearer ${token}` } }).then((r) => r.status);
  /** Registers and returns the session token. */
  async function signUp(email: string, password = PASSWORD): Promise<string> {
    const r = await post("/auth/register", { email, password });
    expect(r.status).toBe(201);
    return r.body.token as string;
  }

  beforeAll(async () => {
    await resetDatabase();
    ({ app, base } = await startApp(testConfig()));
  });
  afterAll(async () => app?.close());

  it("registers with only email and password and signs in immediately — no email sent", async () => {
    const reg = await post("/auth/register", { email: "Ace.Player@Example.com", password: PASSWORD });
    expect(reg.status).toBe(201);
    expect(reg.body.player).toMatchObject({ nickname: "AcePlayer", currency: "USD" });
    expect(await me(reg.body.token)).toBe(200);
    expect((await outbox()).some((m) => m.to === "ace.player@example.com")).toBe(false);

    expect((await post("/auth/login", { email: "ace.player@example.com", password: PASSWORD })).status).toBe(200);
    expect((await post("/auth/login", { email: "Ace.Player@Example.com", password: "wrong-password-123" })).status).toBe(401);
    expect((await post("/auth/login", { email: "nobody@example.com", password: "whatever-123" })).status).toBe(401);
  });

  it("uses a supplied nickname when valid", async () => {
    const r = await post("/auth/register", { email: "named@example.com", password: PASSWORD, nickname: "River Queen" });
    expect(r.body.player.nickname).toBe("River Queen");
  });

  it("refuses a second account for the same email (case-insensitive)", async () => {
    await signUp("taken@example.com");
    const again = await post("/auth/register", { email: "TAKEN@example.com", password: "another-password-1" });
    expect(again.status).toBe(409);
    expect(again.body.message).toMatch(/already exists/);
    // The original password still works; the duplicate attempt changed nothing.
    expect((await post("/auth/login", { email: "taken@example.com", password: PASSWORD })).status).toBe(200);
  });

  it("validates email and password", async () => {
    expect((await post("/auth/register", { email: "bad", password: PASSWORD })).status).toBe(400);
    expect((await post("/auth/register", { email: "short@example.com", password: "short" })).body.message).toMatch(/10 characters/);
    expect((await post("/auth/register", {})).status).toBe(400);
  });

  it("stores only a password hash", async () => {
    await signUp("hashcheck@example.com");
    const acc = await app.get(Database).query("SELECT password_hash, date_of_birth, country FROM accounts WHERE email = $1", ["hashcheck@example.com"]);
    expect(acc.rows[0].password_hash).not.toContain(PASSWORD);
    expect(acc.rows[0]).toMatchObject({ date_of_birth: null, country: null });
  });

  it("the old confirmation endpoints are gone", async () => {
    expect((await post("/auth/verify-email", { token: "x".repeat(43) })).status).toBe(404);
    expect((await post("/auth/resend-verification", { email: "a@example.com" })).status).toBe(404);
  });

  describe("password reset", () => {
    const resetLinkFor = async (email: string) =>
      (await outbox()).find((m) => m.to === email && m.subject === "Reset your PokerTop password")?.link;

    it("resets the password, signs out old sessions, and the link is single-use", async () => {
      const email = "forgetful@example.com";
      const oldSession = await signUp(email);
      expect(await me(oldSession)).toBe(200);

      expect(await post("/auth/forgot-password", { email: "Forgetful@Example.com" })).toEqual({ status: 202, body: { status: "reset_sent" } });
      const link = await resetLinkFor(email);
      expect(link).toMatch(/\/reset-password\?token=/);
      const token = tokenFrom(link!);

      // A weak password is rejected without burning the link.
      expect((await post("/auth/reset-password", { token, password: "short" })).status).toBe(400);

      const done = await post("/auth/reset-password", { token, password: "a-brand-new-password" });
      expect(done.status).toBe(200);
      expect(await me(done.body.token)).toBe(200);
      expect(await me(oldSession)).toBe(401); // revoked
      expect((await outbox()).find((m) => m.to === email)?.subject).toBe("Your PokerTop password was changed");

      expect((await post("/auth/reset-password", { token, password: "another-new-password" })).status).toBe(400);
      expect((await post("/auth/login", { email, password: PASSWORD })).status).toBe(401);
      expect((await post("/auth/login", { email, password: "a-brand-new-password" })).status).toBe(200);
    });

    it("does not reveal whether an email is registered", async () => {
      expect(await post("/auth/forgot-password", { email: "nobody-here@example.com" })).toEqual({ status: 202, body: { status: "reset_sent" } });
      expect((await outbox()).some((m) => m.to === "nobody-here@example.com")).toBe(false);
      expect(await post("/auth/forgot-password", { email: "not-an-email" })).toEqual({ status: 202, body: { status: "reset_sent" } });
    });

    it("rejects expired, unknown and superseded-by-use links", async () => {
      const email = "expiry@example.com";
      await signUp(email);
      await post("/auth/forgot-password", { email });
      const first = tokenFrom((await resetLinkFor(email))!);
      await post("/auth/forgot-password", { email });
      const second = tokenFrom((await resetLinkFor(email))!);
      expect(second).not.toBe(first);

      const db = app.get(Database);
      await db.query("UPDATE password_reset_tokens SET expires_at = now() - interval '1 second' WHERE token_hash = encode(sha256($1::bytea), 'hex')", [second]);
      expect((await post("/auth/reset-password", { token: second, password: "a-brand-new-password" })).status).toBe(400);
      expect((await post("/auth/reset-password", { token: "x".repeat(43), password: "a-brand-new-password" })).status).toBe(400);

      expect((await post("/auth/reset-password", { token: first, password: "a-brand-new-password" })).status).toBe(200);
      const left = await db.query("SELECT count(*)::int AS n FROM password_reset_tokens WHERE used_at IS NULL");
      expect(left.rows[0].n).toBe(0);
    });

    it("rate-limits reset emails per address", async () => {
      const email = "spam-target@example.com";
      await signUp(email);
      const statuses: number[] = [];
      for (let i = 0; i < 4; i++) statuses.push((await post("/auth/forgot-password", { email })).status);
      expect(statuses).toEqual([202, 202, 202, 429]);
    });
  });

  it("suspending a player ends their existing sessions", async () => {
    const email = "suspend-me@example.com";
    const token = await signUp(email);
    await app.get(Database).query("UPDATE players SET status = 'suspended' WHERE id = (SELECT player_id FROM accounts WHERE email = $1)", [email]);
    expect(await me(token)).toBe(401);
    expect((await post("/auth/login", { email, password: PASSWORD })).status).toBe(403);
  });
});

describe.skipIf(!TEST_DB)("dev outbox exposure", () => {
  it("is not served when real SMTP is configured", async () => {
    const { app, base } = await startApp(testConfig({ SMTP_URL: "smtp://127.0.0.1:2525" }));
    try {
      expect((await fetch(`${base}/dev/outbox`)).status).toBe(404);
    } finally {
      await app.close();
    }
  });
});
