import type { INestApplication } from "@nestjs/common";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Database } from "../src/db/database.js";
import { WalletService } from "../src/wallet/wallet.service.js";
import { guest, resetDatabase, sign, startApp, TEST_DB } from "./helpers.js";

if (!TEST_DB) console.warn("[skip] TEST_DATABASE_URL not set — Seamless Wallet integration tests skipped");

describe.skipIf(!TEST_DB)("Evenbeter Seamless Wallet callbacks (real Postgres)", () => {
  let app: INestApplication;
  let base: string;
  let player: { id: string };
  let txn = 0;
  const tx = () => `tx-${Date.now()}-${++txn}`;

  /** POST a callback exactly as the provider would: raw JSON bytes + sign header. */
  async function call(method: string, payload: Record<string, unknown>, opts: { signature?: string; path?: boolean } = {}) {
    const raw = JSON.stringify(opts.path ? payload : { method, ...payload });
    const r = await fetch(`${base}/evenbeter/wallet${opts.path ? `/${method}` : ""}`, {
      method: "POST",
      headers: { "content-type": "application/json", sign: opts.signature ?? sign(raw) },
      body: raw,
    });
    expect(r.status).toBe(200);
    return (await r.json()) as { balance: number; errorCode: number; errorDescription: string };
  }

  beforeAll(async () => {
    await resetDatabase();
    ({ app, base } = await startApp());
    ({ player } = await guest(base));
  });
  afterAll(async () => app?.close());

  it("GetBalance returns the dev-seeded balance in minor units", async () => {
    expect(await call("GetBalance", { userId: player.id, currency: "USD" })).toEqual({
      balance: 10000, errorCode: 0, errorDescription: "",
    });
  });

  it("accepts the per-method URL form too", async () => {
    const r = await call("GetBalance", { userId: player.id, currency: "USD" }, { path: true });
    expect(r.errorCode).toBe(0);
  });

  it("rejects a bad signature (code 1) before touching data", async () => {
    const r = await call("GetCash", { userId: player.id, currency: "USD", amount: 100, transactionId: tx() }, { signature: "deadbeef" });
    expect(r.errorCode).toBe(1);
    expect((await call("GetBalance", { userId: player.id, currency: "USD" })).balance).toBe(10000);
  });

  it("verifies the signature over the exact raw bytes (whitespace matters)", async () => {
    const raw = JSON.stringify({ method: "GetBalance", userId: player.id, currency: "USD" }, null, 2);
    const ok = await fetch(`${base}/evenbeter/wallet`, {
      method: "POST", headers: { "content-type": "application/json", sign: sign(raw) }, body: raw,
    });
    expect(((await ok.json()) as any).errorCode).toBe(0);
    const compact = JSON.stringify(JSON.parse(raw));
    const bad = await fetch(`${base}/evenbeter/wallet`, {
      method: "POST", headers: { "content-type": "application/json", sign: sign(raw) }, body: compact,
    });
    expect(((await bad.json()) as any).errorCode).toBe(1);
  });

  it("unknown player → 2; malformed params → 4; disabled currency → 4", async () => {
    expect((await call("GetBalance", { userId: "00000000-0000-4000-8000-000000000000", currency: "USD" })).errorCode).toBe(2);
    expect((await call("GetBalance", { userId: "not-a-uuid", currency: "USD" })).errorCode).toBe(2);
    expect((await call("GetCash", { userId: player.id, currency: "USD", amount: 1.5, transactionId: tx() })).errorCode).toBe(4);
    expect((await call("GetCash", { userId: player.id, currency: "USD", amount: "100", transactionId: tx() })).errorCode).toBe(4);
    expect((await call("GetCash", { userId: player.id, currency: "USD", amount: -5, transactionId: tx() })).errorCode).toBe(4);
    expect((await call("GetBalance", { userId: player.id, currency: "GBP" })).errorCode).toBe(4);
    expect((await call("Nope", { userId: player.id, currency: "USD" })).errorCode).toBe(4);
  });

  it("player exists but has no wallet in an enabled currency → 4", async () => {
    expect((await call("GetBalance", { userId: player.id, currency: "EUR" })).errorCode).toBe(4);
  });

  it("GetCash debits; insufficient funds → 3 with no mutation", async () => {
    const r = await call("GetCash", { userId: player.id, currency: "USD", amount: 2500, transactionId: tx(), tableId: "t1" });
    expect(r).toMatchObject({ errorCode: 0, balance: 7500 });
    const poor = await call("GetCash", { userId: player.id, currency: "USD", amount: 7501, transactionId: tx() });
    expect(poor).toMatchObject({ errorCode: 3, balance: 7500 });
  });

  it("is idempotent: a replayed GetCash returns success without debiting twice", async () => {
    const id = tx();
    const first = await call("GetCash", { userId: player.id, currency: "USD", amount: 500, transactionId: id });
    const again = await call("GetCash", { userId: player.id, currency: "USD", amount: 500, transactionId: id });
    expect(first.balance).toBe(7000);
    expect(again).toMatchObject({ errorCode: 0, balance: 7000 });
  });

  it("detects a reused transactionId with a conflicting payload (→ 4, no mutation)", async () => {
    const id = tx();
    await call("GetCash", { userId: player.id, currency: "USD", amount: 100, transactionId: id });
    const conflict = await call("GetCash", { userId: player.id, currency: "USD", amount: 999, transactionId: id });
    expect(conflict.errorCode).toBe(4);
    expect(conflict.balance).toBe(6900);
  });

  it("ReturnCash credits and is idempotent (provider retries every 30s)", async () => {
    const id = tx();
    const a = await call("ReturnCash", { userId: player.id, currency: "USD", amount: 1100, transactionId: id });
    const b = await call("ReturnCash", { userId: player.id, currency: "USD", amount: 1100, transactionId: id });
    expect(a.balance).toBe(8000);
    expect(b).toMatchObject({ errorCode: 0, balance: 8000 });
  });

  it("Rollback reverses a GetCash exactly once", async () => {
    const debit = tx();
    await call("GetCash", { userId: player.id, currency: "USD", amount: 3000, transactionId: debit });
    const rb = tx();
    const r1 = await call("Rollback", { userId: player.id, currency: "USD", transactionId: rb, referenceTransactionId: debit, amount: 3000 });
    expect(r1).toMatchObject({ errorCode: 0, balance: 8000 });
    // Replay of the same rollback → success, no mutation.
    const r2 = await call("Rollback", { userId: player.id, currency: "USD", transactionId: rb, referenceTransactionId: debit, amount: 3000 });
    expect(r2).toMatchObject({ errorCode: 0, balance: 8000 });
    // A *different* rollback of the same transaction → refused.
    const r3 = await call("Rollback", { userId: player.id, currency: "USD", transactionId: tx(), referenceTransactionId: debit });
    expect(r3).toMatchObject({ errorCode: 6, balance: 8000 });
  });

  it("Rollback errors: unknown ref → 5; wrong amount / currency / kind → 6", async () => {
    expect((await call("Rollback", { userId: player.id, currency: "USD", transactionId: tx(), referenceTransactionId: "nope" })).errorCode).toBe(5);
    const debit = tx();
    await call("GetCash", { userId: player.id, currency: "USD", amount: 200, transactionId: debit });
    expect((await call("Rollback", { userId: player.id, currency: "USD", transactionId: tx(), referenceTransactionId: debit, amount: 201 })).errorCode).toBe(6);
    const credit = tx();
    await call("ReturnCash", { userId: player.id, currency: "USD", amount: 200, transactionId: credit });
    expect((await call("Rollback", { userId: player.id, currency: "USD", transactionId: tx(), referenceTransactionId: credit })).errorCode).toBe(6);
  });

  it("Rollback of another player's transaction → 6", async () => {
    const other = (await guest(base)).player;
    const debit = tx();
    await call("GetCash", { userId: other.id, currency: "USD", amount: 100, transactionId: debit });
    const r = await call("Rollback", { userId: player.id, currency: "USD", transactionId: tx(), referenceTransactionId: debit });
    expect(r.errorCode).toBe(6);
  });

  it("serializes concurrent debits: never overspends, never double-applies", async () => {
    const p = (await guest(base)).player; // 10000
    const ids = Array.from({ length: 30 }, () => tx());
    // 30 distinct debits of 500 against 10000 → exactly 20 succeed.
    // Plus each id sent twice concurrently → duplicates must not double-debit.
    const results = await Promise.all(
      [...ids, ...ids].map((id) => call("GetCash", { userId: p.id, currency: "USD", amount: 500, transactionId: id })),
    );
    const final = await call("GetBalance", { userId: p.id, currency: "USD" });
    expect(final.balance).toBe(0);
    expect(results.filter((r) => r.errorCode === 3).length).toBeGreaterThanOrEqual(20);
    expect(results.every((r) => r.errorCode === 0 || r.errorCode === 3)).toBe(true);
  });

  it("ledger is append-only and reconciles with every wallet balance", async () => {
    const db = app.get(Database);
    await expect(db.query("UPDATE ledger_entries SET amount = 0")).rejects.toThrow(/append-only/);
    await expect(db.query("DELETE FROM ledger_entries")).rejects.toThrow(/append-only/);
    expect(await app.get(WalletService).findLedgerMismatches()).toEqual([]);
  });

  it("database constraint refuses a negative balance even if app logic were bypassed", async () => {
    const db = app.get(Database);
    await expect(db.query("UPDATE wallets SET balance = -1 WHERE player_id = $1", [player.id])).rejects.toThrow(/check/i);
  });

  it("suspended players cannot stake, but can still be paid out", async () => {
    const p = (await guest(base)).player;
    await app.get(Database).query("UPDATE players SET status = 'self_excluded' WHERE id = $1", [p.id]);
    expect((await call("GetCash", { userId: p.id, currency: "USD", amount: 100, transactionId: tx() })).errorCode).toBe(4);
    expect((await call("ReturnCash", { userId: p.id, currency: "USD", amount: 100, transactionId: tx() })).errorCode).toBe(0);
  });
});
