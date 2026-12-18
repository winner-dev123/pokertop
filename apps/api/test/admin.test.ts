import type { INestApplication } from "@nestjs/common";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { permissionsFor } from "../src/admin/staff.js";
import { Database } from "../src/db/database.js";
import { guest, resetDatabase, startApp, TEST_DB, testConfig } from "./helpers.js";

describe("staff permissions", () => {
  it("maps roles to the least privilege each job needs", () => {
    expect(permissionsFor(["support"])).toEqual(["players:read", "players:status"]);
    expect(permissionsFor(["finance"])).toEqual(["ledger:read", "players:read", "wallet:adjust"]);
    expect(permissionsFor(["support", "finance"])).not.toContain("players:close");
    expect(permissionsFor(["admin"])).toContain("audit:read");
  });
});

if (!TEST_DB) console.warn("[skip] TEST_DATABASE_URL not set — admin integration tests skipped");

describe.skipIf(!TEST_DB)("Admin back office", () => {
  let app: INestApplication;
  let base: string;
  let db: Database;
  type Session = Awaited<ReturnType<typeof guest>>;
  let support: Session, finance: Session, admin: Session;

  async function call(s: Session | null, method: string, path: string, body?: unknown) {
    const r = await fetch(`${base}${path}`, {
      method,
      headers: { "content-type": "application/json", ...(s ? { authorization: `Bearer ${s.token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: r.status, body: (await r.json().catch(() => null)) as any };
  }
  const grant = (s: Session, role: string) =>
    db.query("INSERT INTO staff_roles (player_id, role, granted_by) VALUES ($1, $2, 'test')", [s.player.id, role]);
  const balance = async (id: string) =>
    Number((await db.query("SELECT balance FROM wallets WHERE player_id = $1 AND currency = 'USD'", [id])).rows[0].balance);
  const key = () => `k-${Math.random().toString(36).slice(2, 12)}`;

  beforeAll(async () => {
    await resetDatabase();
    ({ app, base } = await startApp(testConfig({ ADMIN_MAX_ADJUSTMENT_MINOR: "100000" })));
    db = app.get(Database);
    [support, finance, admin] = await Promise.all([guest(base, "SupportSam"), guest(base, "FinanceFay"), guest(base, "AdminAda")]);
    await grant(support, "support");
    await grant(finance, "finance");
    await grant(admin, "admin");
  });
  afterAll(async () => app?.close());

  it("is closed to anonymous users and ordinary players", async () => {
    const player = await guest(base);
    expect((await call(null, "GET", "/admin/me")).status).toBe(401);
    expect((await call(player, "GET", "/admin/me")).status).toBe(403);
    expect((await call(player, "GET", "/admin/players")).status).toBe(403);
    expect((await call(player, "GET", "/me")).body.staffRoles).toEqual([]);
    expect((await call(admin, "GET", "/me")).body.staffRoles).toEqual(["admin"]);
    expect((await call(support, "GET", "/admin/me")).body).toMatchObject({ roles: ["support"], permissions: ["players:read", "players:status"] });
  });

  it("support can find a player, suspend (ending their sessions) and reactivate them", async () => {
    const target = await guest(base, "TroubleTom");
    const found = await call(support, "GET", "/admin/players?q=troubl");
    expect(found.body.map((p: any) => p.id)).toContain(target.player.id);
    expect((await call(support, "GET", `/admin/players?q=${target.player.id}`)).body).toHaveLength(1);
    expect((await call(support, "GET", "/admin/players?q=%25")).status).toBe(200); // wildcard is escaped, not an error

    expect((await call(support, "POST", `/admin/players/${target.player.id}/status`, { status: "suspended" })).status).toBe(400); // reason
    const s = await call(support, "POST", `/admin/players/${target.player.id}/status`, { status: "suspended", reason: "Chargeback investigation #42" });
    expect(s.status).toBe(201);
    expect(s.body.status).toBe("suspended");
    expect(s.body.audit[0]).toMatchObject({ actor: "SupportSam", action: "player.status.suspended", reason: "Chargeback investigation #42" });
    expect((await call(target, "GET", "/me")).status).toBe(401);

    expect((await call(support, "POST", `/admin/players/${target.player.id}/status`, { status: "suspended", reason: "again again" })).status).toBe(409);
    expect((await call(support, "POST", `/admin/players/${target.player.id}/status`, { status: "active", reason: "Investigation cleared" })).body.status).toBe("active");
    // Suspension bumped the session epoch, so the old token stays dead after reactivation.
    expect((await call(target, "GET", "/me")).status).toBe(401);
  });

  it("enforces role boundaries", async () => {
    const target = await guest(base);
    expect((await call(support, "POST", `/admin/players/${target.player.id}/status`, { status: "closed", reason: "fraud ring" })).status).toBe(403);
    expect((await call(support, "POST", `/admin/players/${target.player.id}/adjustments`, { amount: 100, currency: "USD", reason: "goodwill", idempotencyKey: key() })).status).toBe(403);
    expect((await call(support, "GET", "/admin/audit")).status).toBe(403);
    expect((await call(finance, "POST", `/admin/players/${target.player.id}/status`, { status: "suspended", reason: "not my job" })).status).toBe(403);
    expect((await call(finance, "GET", "/admin/reconciliation")).body).toMatchObject({ ok: true, mismatches: [] });
  });

  it("staff can't act on their own account", async () => {
    expect((await call(finance, "POST", `/admin/players/${finance.player.id}/adjustments`, { amount: 100, currency: "USD", reason: "pay myself", idempotencyKey: key() })).status).toBe(403);
    expect((await call(admin, "POST", `/admin/players/${admin.player.id}/status`, { status: "suspended", reason: "testing self" })).status).toBe(403);
  });

  it("adjustments are ledgered, audited, capped and idempotent", async () => {
    const target = await guest(base);
    const start = await balance(target.player.id);
    const k = key();
    const body = { amount: 2_500, currency: "USD", reason: "Goodwill credit for outage", idempotencyKey: k };
    const first = await call(finance, "POST", `/admin/players/${target.player.id}/adjustments`, body);
    expect(first).toMatchObject({ status: 201, body: { balance: start + 2_500, duplicate: false } });
    const replay = await call(finance, "POST", `/admin/players/${target.player.id}/adjustments`, body);
    expect(replay.body).toMatchObject({ balance: start + 2_500, duplicate: true });
    expect((await call(finance, "POST", `/admin/players/${target.player.id}/adjustments`, { ...body, amount: 9_999 })).status).toBe(409);
    expect(await balance(target.player.id)).toBe(start + 2_500);

    const ledger = await db.query("SELECT kind, amount, metadata FROM ledger_entries WHERE player_id = $1 AND kind = 'ADJUSTMENT'", [target.player.id]);
    expect(ledger.rows).toHaveLength(1);
    expect(ledger.rows[0].metadata).toMatchObject({ by: finance.player.id, reason: "Goodwill credit for outage" });
    const audit = await db.query("SELECT action, details FROM admin_audit_log WHERE target_player_id = $1", [target.player.id]);
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0].details).toMatchObject({ amount: 2_500, currency: "USD" });

    const debit = (amount: number) => call(finance, "POST", `/admin/players/${target.player.id}/adjustments`, { amount, currency: "USD", reason: "Correction debit", idempotencyKey: key() });
    expect((await debit(-(start + 2_501))).status).toBe(409); // would go negative
    expect((await debit(100_001)).status).toBe(400); // over cap
    expect((await debit(0)).status).toBe(400);
    expect((await debit(1.5)).status).toBe(400);
    expect((await call(finance, "POST", `/admin/players/${target.player.id}/adjustments`, { ...body, idempotencyKey: "bad key!" })).status).toBe(400);
    expect((await call(finance, "POST", `/admin/players/${target.player.id}/adjustments`, { ...body, currency: "XYZ", idempotencyKey: key() })).status).toBe(400);
    expect((await call(finance, "GET", "/admin/reconciliation")).body.ok).toBe(true);
  });

  it("concurrent double-submits with one key apply exactly once", async () => {
    const target = await guest(base);
    const start = await balance(target.player.id);
    const body = { amount: 700, currency: "USD", reason: "Double-click test", idempotencyKey: key() };
    const results = await Promise.all(Array.from({ length: 8 }, () => call(finance, "POST", `/admin/players/${target.player.id}/adjustments`, body)));
    expect(results.every((r) => r.status === 201)).toBe(true);
    expect(results.filter((r) => !r.body.duplicate)).toHaveLength(1);
    expect(await balance(target.player.id)).toBe(start + 700);
  });

  it("admin closes accounts only at zero balance; closed is final", async () => {
    const target = await guest(base);
    const id = target.player.id;
    const close = () => call(admin, "POST", `/admin/players/${id}/status`, { status: "closed", reason: "Player requested closure" });
    expect((await close()).status).toBe(409);
    const bal = await balance(id);
    expect((await call(admin, "POST", `/admin/players/${id}/adjustments`, { amount: -bal, currency: "USD", reason: "Balance paid out by bank transfer", idempotencyKey: key() })).status).toBe(201);
    expect((await close()).body.status).toBe("closed");
    expect((await call(admin, "POST", `/admin/players/${id}/status`, { status: "active", reason: "changed my mind" })).status).toBe(409);

    const audit = await call(admin, "GET", "/admin/audit?limit=5");
    expect(audit.body[0]).toMatchObject({ action: "player.status.closed", targetPlayerId: id, actor: "AdminAda" });
  });

  it("never overrides a player's self-exclusion", async () => {
    const target = await guest(base);
    await db.query("UPDATE players SET status = 'self_excluded' WHERE id = $1", [target.player.id]);
    expect((await call(admin, "POST", `/admin/players/${target.player.id}/status`, { status: "active", reason: "please let me play" })).status).toBe(409);
  });

  it("revoking a role takes effect on the next request", async () => {
    const temp = await guest(base);
    await grant(temp, "support");
    expect((await call(temp, "GET", "/admin/players")).status).toBe(200);
    await db.query("DELETE FROM staff_roles WHERE player_id = $1", [temp.player.id]);
    expect((await call(temp, "GET", "/admin/players")).status).toBe(403);
  });

  it("the audit log is append-only at the database level", async () => {
    await expect(db.query("UPDATE admin_audit_log SET reason = 'tampered'")).rejects.toThrow(/append-only/);
    await expect(db.query("DELETE FROM admin_audit_log")).rejects.toThrow(/append-only/);
  });
});
