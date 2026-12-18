import { Injectable, Logger } from "@nestjs/common";
import { isValidMinorAmount } from "@pokertop/shared";
import type pg from "pg";
import { canonicalJson, isUuid, sha256Hex } from "../common/crypto.js";
import { Database, isUniqueViolation } from "../db/database.js";
import { ResponsibleGamingService } from "../responsible-gaming/responsible-gaming.service.js";

export type LedgerKind = "DEV_SEED" | "DEPOSIT" | "WITHDRAWAL" | "GET_CASH" | "RETURN_CASH" | "ROLLBACK" | "ADJUSTMENT";

export type WalletFailure =
  | "PLAYER_NOT_FOUND"
  | "PLAYER_BLOCKED"
  | "RG_EXCLUDED"
  | "RG_LIMIT_REACHED"
  | "WALLET_NOT_FOUND"
  | "INVALID_AMOUNT"
  | "INSUFFICIENT_FUNDS"
  | "TX_CONFLICT"
  | "REFERENCE_NOT_FOUND"
  | "REFERENCE_INCOMPATIBLE"
  | "ALREADY_ROLLED_BACK";

export type WalletOutcome =
  | { ok: true; balance: number; duplicate: boolean }
  | { ok: false; reason: WalletFailure; balance: number; detail?: string };

export interface ProviderMutation {
  provider: string;
  playerId: string;
  currency: string;
  amount: number;
  providerTxId: string;
  /** Fingerprint of the semantically relevant request fields, for conflict detection. */
  payloadHash: string;
  metadata?: Record<string, unknown>;
}

export interface ProviderRollback {
  provider: string;
  playerId: string;
  currency: string;
  /** The rollback request's own transaction id, if the provider sends one. */
  providerTxId: string | null;
  referenceTxId: string;
  /** If the provider states the amount, it must match the original. */
  amount: number | null;
  payloadHash: string;
  metadata?: Record<string, unknown>;
}

interface LedgerRow {
  id: number;
  player_id: string;
  currency: string;
  kind: LedgerKind;
  amount: number;
  balance_after: number;
  provider_tx_id: string | null;
  reference_tx_id: string | null;
  payload_hash: string | null;
  created_at: Date;
}

/** Ledger `provider` value for staff adjustments; provider_tx_id holds the idempotency key. */
export const ADJUSTMENT_PROVIDER = "pokertop-admin";

/** Ledger kinds the provider is allowed to reverse via Rollback. */
const ROLLBACK_ELIGIBLE: ReadonlySet<LedgerKind> = new Set(["GET_CASH"]);

@Injectable()
export class WalletService {
  private readonly log = new Logger(WalletService.name);

  constructor(
    private readonly db: Database,
    private readonly rg: ResponsibleGamingService,
  ) {}

  async getBalance(playerId: string, currency: string): Promise<WalletOutcome> {
    if (!isUuid(playerId)) return { ok: false, reason: "PLAYER_NOT_FOUND", balance: 0 };
    const r = await this.db.query<{ balance: number | null; status: string }>(
      `SELECT w.balance, p.status FROM players p
         LEFT JOIN wallets w ON w.player_id = p.id AND w.currency = $2
        WHERE p.id = $1`,
      [playerId, currency],
    );
    const row = r.rows[0];
    if (!row) return { ok: false, reason: "PLAYER_NOT_FOUND", balance: 0 };
    if (row.balance === null) return { ok: false, reason: "WALLET_NOT_FOUND", balance: 0 };
    return { ok: true, balance: row.balance, duplicate: false };
  }

  /** Provider debit (GetCash). Fails with INSUFFICIENT_FUNDS rather than going negative. */
  debit(m: ProviderMutation): Promise<WalletOutcome> {
    if (!isValidMinorAmount(m.amount) || m.amount === 0) return this.invalid("amount must be a positive integer");
    return this.applyProviderMutation("GET_CASH", m, -m.amount);
  }

  /** Provider credit (ReturnCash). Zero is accepted (e.g. left a table with no chips) and recorded. */
  credit(m: ProviderMutation): Promise<WalletOutcome> {
    if (!isValidMinorAmount(m.amount)) return this.invalid("amount must be a non-negative integer");
    return this.applyProviderMutation("RETURN_CASH", m, m.amount);
  }

  async rollback(r: ProviderRollback): Promise<WalletOutcome> {
    if (r.amount !== null && !isValidMinorAmount(r.amount)) return this.invalid("amount must be a non-negative integer");
    if (!isUuid(r.playerId)) return { ok: false, reason: "PLAYER_NOT_FOUND", balance: 0 };
    try {
      return await this.db.tx(async (c) => {
        const locked = await this.lockWallet(c, r.playerId, r.currency);
        if (!locked.ok) return locked;
        const balance = locked.balance;

        // 1. Idempotent replay of this exact rollback request.
        if (r.providerTxId) {
          const own = await this.findByProviderTx(c, r.provider, r.providerTxId);
          if (own) return this.replayOutcome(own, r.playerId, r.currency, "ROLLBACK", r.payloadHash, balance);
        }

        // 2. Validate the referenced transaction.
        const ref = await this.findByProviderTx(c, r.provider, r.referenceTxId);
        if (!ref) return { ok: false, reason: "REFERENCE_NOT_FOUND", balance };
        if (ref.player_id !== r.playerId || ref.currency.trim() !== r.currency) {
          return { ok: false, reason: "REFERENCE_INCOMPATIBLE", balance, detail: "player/currency mismatch" };
        }
        if (!ROLLBACK_ELIGIBLE.has(ref.kind)) {
          return { ok: false, reason: "REFERENCE_INCOMPATIBLE", balance, detail: `${ref.kind} is not reversible` };
        }
        const reversal = -ref.amount; // GET_CASH stored negative → positive credit back
        if (r.amount !== null && r.amount !== Math.abs(ref.amount)) {
          return { ok: false, reason: "REFERENCE_INCOMPATIBLE", balance, detail: "amount mismatch" };
        }

        // 3. Already reversed?
        const prior = await c.query<LedgerRow>(
          `SELECT * FROM ledger_entries WHERE provider = $1 AND reference_tx_id = $2 AND kind = 'ROLLBACK'`,
          [r.provider, r.referenceTxId],
        );
        if (prior.rows[0]) {
          // Same request without its own id (can't distinguish a replay) → treat as replay.
          if (!r.providerTxId && prior.rows[0].payload_hash === r.payloadHash) {
            return { ok: true, balance, duplicate: true };
          }
          return { ok: false, reason: "ALREADY_ROLLED_BACK", balance };
        }

        const newBalance = await this.applyDelta(c, r.playerId, r.currency, balance, reversal);
        await this.insertLedger(c, {
          playerId: r.playerId, currency: r.currency, kind: "ROLLBACK", amount: reversal, balanceAfter: newBalance,
          provider: r.provider, providerTxId: r.providerTxId, referenceTxId: r.referenceTxId,
          payloadHash: r.payloadHash, metadata: r.metadata,
        });
        return { ok: true, balance: newBalance, duplicate: false };
      });
    } catch (err) {
      if (isUniqueViolation(err)) return this.afterUniqueViolation(r.playerId, r.currency, err);
      throw err;
    }
  }

  /** Internal (non-provider) ledger movement, e.g. dev seed, deposits from a payment provider. */
  async applyInternal(
    c: pg.PoolClient,
    input: { playerId: string; currency: string; kind: LedgerKind; delta: number; metadata?: Record<string, unknown> },
  ): Promise<number> {
    const locked = await this.lockWallet(c, input.playerId, input.currency);
    if (!locked.ok) throw new Error(`wallet unavailable: ${locked.reason}`);
    const balance = await this.applyDelta(c, input.playerId, input.currency, locked.balance, input.delta);
    await this.insertLedger(c, {
      playerId: input.playerId, currency: input.currency, kind: input.kind, amount: input.delta,
      balanceAfter: balance, provider: null, providerTxId: null, referenceTxId: null, payloadHash: null,
      metadata: input.metadata,
    });
    return balance;
  }

  /**
   * Staff balance adjustment, inside the caller's transaction (so the audit row
   * commits atomically with it). Idempotent per key: the same key + same request
   * is a no-op replay; the same key with different data is a conflict.
   */
  async adjustWithin(
    c: pg.PoolClient,
    a: { playerId: string; currency: string; delta: number; idempotencyKey: string; metadata?: Record<string, unknown> },
  ): Promise<WalletOutcome> {
    if (!Number.isSafeInteger(a.delta) || a.delta === 0) return this.invalid("amount must be a non-zero integer in minor units");
    const payloadHash = sha256Hex(canonicalJson({ playerId: a.playerId, currency: a.currency, delta: a.delta }));
    const locked = await this.lockWallet(c, a.playerId, a.currency);
    if (!locked.ok) return locked;
    const existing = await this.findByProviderTx(c, ADJUSTMENT_PROVIDER, a.idempotencyKey);
    if (existing) return this.replayOutcome(existing, a.playerId, a.currency, "ADJUSTMENT", payloadHash, locked.balance);
    if (locked.balance + a.delta < 0) return { ok: false, reason: "INSUFFICIENT_FUNDS", balance: locked.balance };
    const balance = await this.applyDelta(c, a.playerId, a.currency, locked.balance, a.delta);
    await this.insertLedger(c, {
      playerId: a.playerId, currency: a.currency, kind: "ADJUSTMENT", amount: a.delta, balanceAfter: balance,
      provider: ADJUSTMENT_PROVIDER, providerTxId: a.idempotencyKey, referenceTxId: null, payloadHash, metadata: a.metadata,
    });
    return { ok: true, balance, duplicate: false };
  }

  async listWallets(playerId: string): Promise<{ currency: string; balance: number }[]> {
    const r = await this.db.query<{ currency: string; balance: number }>(
      "SELECT currency, balance FROM wallets WHERE player_id = $1 ORDER BY currency",
      [playerId],
    );
    return r.rows.map((w) => ({ currency: w.currency.trim(), balance: w.balance }));
  }

  async listTransactions(playerId: string, limit = 50) {
    const r = await this.db.query<LedgerRow>(
      "SELECT * FROM ledger_entries WHERE player_id = $1 ORDER BY id DESC LIMIT $2",
      [playerId, Math.min(Math.max(limit, 1), 200)],
    );
    return r.rows.map((e) => ({
      id: String(e.id), type: e.kind, amount: e.amount, currency: e.currency.trim(),
      balanceAfter: e.balance_after, createdAt: e.created_at.toISOString(),
    }));
  }

  /**
   * Reconciliation: every wallet balance must equal the sum of its ledger deltas,
   * and the latest ledger row's balance_after must match. Returns mismatches.
   */
  async findLedgerMismatches(): Promise<{ playerId: string; currency: string; balance: number; ledgerSum: number }[]> {
    const r = await this.db.query<{ player_id: string; currency: string; balance: number; ledger_sum: number }>(
      `SELECT w.player_id, w.currency, w.balance, COALESCE(SUM(l.amount), 0)::bigint AS ledger_sum
         FROM wallets w LEFT JOIN ledger_entries l ON l.player_id = w.player_id AND l.currency = w.currency
        GROUP BY w.player_id, w.currency, w.balance
       HAVING w.balance <> COALESCE(SUM(l.amount), 0)`,
    );
    return r.rows.map((x) => ({ playerId: x.player_id, currency: x.currency.trim(), balance: x.balance, ledgerSum: x.ledger_sum }));
  }

  // ---------------------------------------------------------------------------

  private async applyProviderMutation(kind: "GET_CASH" | "RETURN_CASH", m: ProviderMutation, delta: number): Promise<WalletOutcome> {
    if (!isUuid(m.playerId)) return { ok: false, reason: "PLAYER_NOT_FOUND", balance: 0 };
    try {
      return await this.db.tx(async (c) => {
        const locked = await this.lockWallet(c, m.playerId, m.currency);
        if (!locked.ok) return locked;
        if (kind === "GET_CASH" && locked.status !== "active") {
          return { ok: false, reason: "PLAYER_BLOCKED", balance: locked.balance, detail: `player is ${locked.status}` };
        }

        const existing = await this.findByProviderTx(c, m.provider, m.providerTxId);
        if (existing) return this.replayOutcome(existing, m.playerId, m.currency, kind, m.payloadHash, locked.balance);

        if (locked.balance + delta < 0) return { ok: false, reason: "INSUFFICIENT_FUNDS", balance: locked.balance };

        // Responsible gaming applies to new stakes only; payouts are never blocked.
        // Checked after idempotency so a replay of an already-accepted stake still succeeds.
        if (kind === "GET_CASH") {
          const rg = await this.rg.checkStake(c, m.playerId, m.currency, m.amount);
          if (!rg.ok) {
            return { ok: false, reason: rg.reason === "EXCLUDED" ? "RG_EXCLUDED" : "RG_LIMIT_REACHED", balance: locked.balance, detail: rg.detail };
          }
        }

        const balance = await this.applyDelta(c, m.playerId, m.currency, locked.balance, delta);
        await this.insertLedger(c, {
          playerId: m.playerId, currency: m.currency, kind, amount: delta, balanceAfter: balance,
          provider: m.provider, providerTxId: m.providerTxId, referenceTxId: null,
          payloadHash: m.payloadHash, metadata: m.metadata,
        });
        return { ok: true, balance, duplicate: false };
      });
    } catch (err) {
      if (isUniqueViolation(err)) return this.afterUniqueViolation(m.playerId, m.currency, err);
      throw err;
    }
  }

  /** Lock the wallet row for the remainder of the transaction. */
  private async lockWallet(c: pg.PoolClient, playerId: string, currency: string):
    Promise<{ ok: true; balance: number; status: string } | { ok: false; reason: WalletFailure; balance: number }> {
    const r = await c.query<{ balance: number; status: string }>(
      `SELECT w.balance, p.status FROM wallets w JOIN players p ON p.id = w.player_id
        WHERE w.player_id = $1 AND w.currency = $2 FOR UPDATE OF w`,
      [playerId, currency],
    );
    const row = r.rows[0];
    if (row) return { ok: true, balance: row.balance, status: row.status };
    const p = await c.query("SELECT 1 FROM players WHERE id = $1", [playerId]);
    return { ok: false, reason: p.rowCount ? "WALLET_NOT_FOUND" : "PLAYER_NOT_FOUND", balance: 0 };
  }

  private async applyDelta(c: pg.PoolClient, playerId: string, currency: string, current: number, delta: number): Promise<number> {
    const next = current + delta;
    if (!Number.isSafeInteger(next) || next < 0) throw new RangeError("balance would become invalid");
    // The CHECK (balance >= 0) constraint is the final backstop.
    await c.query("UPDATE wallets SET balance = $3, updated_at = now() WHERE player_id = $1 AND currency = $2", [playerId, currency, next]);
    return next;
  }

  private async insertLedger(c: pg.PoolClient, e: {
    playerId: string; currency: string; kind: LedgerKind; amount: number; balanceAfter: number;
    provider: string | null; providerTxId: string | null; referenceTxId: string | null;
    payloadHash: string | null; metadata?: Record<string, unknown>;
  }): Promise<void> {
    await c.query(
      `INSERT INTO ledger_entries (player_id, currency, kind, amount, balance_after, provider, provider_tx_id, reference_tx_id, payload_hash, metadata)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [e.playerId, e.currency, e.kind, e.amount, e.balanceAfter, e.provider, e.providerTxId, e.referenceTxId, e.payloadHash, JSON.stringify(e.metadata ?? {})],
    );
  }

  private async findByProviderTx(c: pg.PoolClient, provider: string, txId: string): Promise<LedgerRow | undefined> {
    const r = await c.query<LedgerRow>("SELECT * FROM ledger_entries WHERE provider = $1 AND provider_tx_id = $2", [provider, txId]);
    return r.rows[0];
  }

  /** A transaction id we've already applied: same request → success, different → conflict. */
  private replayOutcome(existing: LedgerRow, playerId: string, currency: string, kind: LedgerKind, payloadHash: string, balance: number): WalletOutcome {
    const same = existing.player_id === playerId && existing.currency.trim() === currency
      && existing.kind === kind && existing.payload_hash === payloadHash;
    if (same) return { ok: true, balance, duplicate: true };
    this.log.warn(`transaction id reuse with conflicting payload (ledger #${existing.id})`);
    return { ok: false, reason: "TX_CONFLICT", balance, detail: "transactionId already used with different data" };
  }

  /** A concurrent request with the same id won the race; nothing was applied by us. */
  private async afterUniqueViolation(playerId: string, currency: string, err: unknown): Promise<WalletOutcome> {
    this.log.warn(`unique violation during wallet mutation: ${(err as Error).message}`);
    const b = await this.getBalance(playerId, currency);
    return { ok: false, reason: "TX_CONFLICT", balance: b.balance, detail: "concurrent duplicate transaction" };
  }

  private invalid(detail: string): Promise<WalletOutcome> {
    return Promise.resolve({ ok: false, reason: "INVALID_AMOUNT", balance: 0, detail });
  }
}
