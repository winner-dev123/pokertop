import type { INestApplication } from "@nestjs/common";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Database } from "../src/db/database.js";
import { LIMIT_COOLING_MS, ResponsibleGamingService } from "../src/responsible-gaming/responsible-gaming.service.js";
import { guest, resetDatabase, sign, startApp, TEST_DB } from "./helpers.js";

if (!TEST_DB) console.warn("[skip] TEST_DATABASE_URL not set — responsible gaming integration tests skipped");

describe.skipIf(!TEST_DB)("Responsible gaming controls", () => {
  let app: INestApplication;
  let base: string;
  let n = 0;
  const tx = () => `rg-${Date.now()}-${++n}`;

  async function cb(method: string, payload: Record<string, unknown>) {
    const raw = JSON.stringify({ method, currency: "USD", ...payload });
    const r = await fetch(`${base}/evenbeter/wallet`, {
      method: "POST", headers: { "content-type": "application/json", sign: sign(raw) }, body: raw,
    });
    return (await r.json()) as { balance: number; errorCode: number; errorDescription: string };
  }
  async function api(token: string, method: string, path: string, body?: unknown) {
    const r = await fetch(`${base}${path}`, {
      method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: r.status, body: (await r.json()) as any };
  }

  beforeAll(async () => {
    await resetDatabase();
    ({ app, base } = await startApp());
  });
  afterAll(async () => {
    if (app) app.get(ResponsibleGamingService).now = () => new Date();
    await app?.close();
  });

  it("enforces a daily stake limit (net of rollbacks) without blocking payouts", async () => {
    const { token, player } = await guest(base); // balance 10000
    const set = await api(token, "PUT", "/responsible-gaming/limits", { period: "day", amount: 1000 });
    expect(set.status).toBe(200);
    expect(set.body.limits.find((l: any) => l.period === "day").limit).toBe(1000);

    const first = tx();
    expect((await cb("GetCash", { userId: player.id, amount: 800, transactionId: first })).errorCode).toBe(0);
    const over = await cb("GetCash", { userId: player.id, amount: 300, transactionId: tx() });
    expect(over.errorCode).toBe(4);
    expect(over.errorDescription).toMatch(/stake limit/);
    expect(over.balance).toBe(9200);

    // A replay of the already-accepted stake still succeeds (idempotency beats limits).
    expect((await cb("GetCash", { userId: player.id, amount: 800, transactionId: first })).errorCode).toBe(0);

    // Payouts are always allowed.
    expect((await cb("ReturnCash", { userId: player.id, amount: 5000, transactionId: tx() })).errorCode).toBe(0);

    // Rolling back the stake frees the allowance.
    await cb("Rollback", { userId: player.id, transactionId: tx(), referenceTransactionId: first });
    expect((await cb("GetCash", { userId: player.id, amount: 1000, transactionId: tx() })).errorCode).toBe(0);
    const status = await api(token, "GET", "/responsible-gaming");
    expect(status.body.limits.find((l: any) => l.period === "day").used).toBe(1000);
  });

  it("concurrent stakes cannot jointly exceed a limit", async () => {
    const { token, player } = await guest(base);
    await api(token, "PUT", "/responsible-gaming/limits", { period: "week", amount: 2000 });
    const results = await Promise.all(
      Array.from({ length: 12 }, () => cb("GetCash", { userId: player.id, amount: 500, transactionId: tx() })),
    );
    expect(results.filter((r) => r.errorCode === 0).length).toBe(4);
    expect((await cb("GetBalance", { userId: player.id })).balance).toBe(8000);
  });

  it("tightening applies now; loosening waits for the 24h cooling period", async () => {
    const rg = app.get(ResponsibleGamingService);
    const { token, player } = await guest(base);
    await api(token, "PUT", "/responsible-gaming/limits", { period: "day", amount: 500 });

    const loosen = await api(token, "PUT", "/responsible-gaming/limits", { period: "day", amount: 5000 });
    const day = loosen.body.limits.find((l: any) => l.period === "day");
    expect(day.limit).toBe(500);
    expect(day.pending.limit).toBe(5000);
    expect((await cb("GetCash", { userId: player.id, amount: 600, transactionId: tx() })).errorCode).toBe(4);

    // Tightening again cancels the pending increase immediately.
    const tighten = await api(token, "PUT", "/responsible-gaming/limits", { period: "day", amount: 400 });
    expect(tighten.body.limits.find((l: any) => l.period === "day")).toMatchObject({ limit: 400, pending: null });

    // Request removal, then jump past the cooling period.
    await api(token, "PUT", "/responsible-gaming/limits", { period: "day", amount: null });
    const realNow = Date.now();
    rg.now = () => new Date(realNow + LIMIT_COOLING_MS + 60_000);
    try {
      const later = await api(token, "GET", "/responsible-gaming");
      expect(later.body.limits.find((l: any) => l.period === "day")).toMatchObject({ limit: null, pending: null });
      expect((await cb("GetCash", { userId: player.id, amount: 600, transactionId: tx() })).errorCode).toBe(0);
    } finally {
      rg.now = () => new Date();
    }
  });

  it("self-exclusion blocks stakes immediately, still pays out, and cannot be edited", async () => {
    const { token, player } = await guest(base);
    const ex = await api(token, "POST", "/responsible-gaming/exclusion", { duration: "7d" });
    expect(ex.status).toBe(201);
    expect(ex.body.exclusion.kind).toBe("cool_off");
    const stake = await cb("GetCash", { userId: player.id, amount: 100, transactionId: tx() });
    expect(stake.errorCode).toBe(4);
    expect(stake.errorDescription).toMatch(/cool_off until/);
    expect((await cb("ReturnCash", { userId: player.id, amount: 100, transactionId: tx() })).errorCode).toBe(0);
    await expect(app.get(Database).query("DELETE FROM rg_exclusions WHERE player_id = $1", [player.id]))
      .rejects.toThrow(/append-only/);
  });

  it("validates input", async () => {
    const { token } = await guest(base);
    expect((await api(token, "PUT", "/responsible-gaming/limits", { period: "year", amount: 1 })).status).toBe(400);
    expect((await api(token, "PUT", "/responsible-gaming/limits", { period: "day", amount: 1.5 })).status).toBe(400);
    expect((await api(token, "POST", "/responsible-gaming/exclusion", { duration: "forever-ish" })).status).toBe(400);
  });
});

describe.skipIf(!TEST_DB)("Ledger reconciliation", () => {
  it("reports clean books, then flags money moved outside the ledger", async () => {
    const { ReconciliationService } = await import("../src/wallet/reconciliation.service.js");
    const { app, base } = await startApp();
    try {
      const { player } = await guest(base);
      const rec = app.get(ReconciliationService);
      expect((await rec.run()).ok).toBe(true);
      // Simulate a rogue write that bypasses the wallet service.
      await app.get(Database).query("UPDATE wallets SET balance = balance + 1 WHERE player_id = $1", [player.id]);
      const bad = await rec.run();
      expect(bad).toMatchObject({ ok: false, mismatches: 1 });
      const health = (await (await fetch(`${base}/health`)).json()) as any;
      expect(health.ledger).toMatchObject({ status: "mismatch" });
      expect(health.ledger.mismatches).toBeUndefined(); // details are staff-only
      await app.get(Database).query("UPDATE wallets SET balance = balance - 1 WHERE player_id = $1", [player.id]);
    } finally {
      await app.close();
    }
  });
});
