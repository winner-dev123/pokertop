import { BadRequestException, Inject, Injectable } from "@nestjs/common";
import { isValidMinorAmount } from "@pokertop/shared";
import type pg from "pg";
import { APP_CONFIG, type AppConfig } from "../config/config.js";
import { Database, type Queryable } from "../db/database.js";

export type LimitPeriod = "day" | "week" | "month";
export const LIMIT_PERIODS: readonly LimitPeriod[] = ["day", "week", "month"];
/** Rolling windows — stricter than calendar periods and impossible to game at midnight. */
const WINDOW_SQL: Record<LimitPeriod, string> = { day: "1 day", week: "7 days", month: "30 days" };

/** Loosening a limit (increase or removal) only takes effect after this cooling period. */
export const LIMIT_COOLING_MS = 24 * 60 * 60 * 1000;

export const EXCLUSION_DURATIONS = {
  "24h": { kind: "cool_off", ms: 24 * 3600e3 },
  "7d": { kind: "cool_off", ms: 7 * 24 * 3600e3 },
  "30d": { kind: "cool_off", ms: 30 * 24 * 3600e3 },
  "6m": { kind: "self_exclusion", ms: 182 * 24 * 3600e3 },
  "1y": { kind: "self_exclusion", ms: 365 * 24 * 3600e3 },
  permanent: { kind: "self_exclusion", ms: null },
} as const;
export type ExclusionDuration = keyof typeof EXCLUSION_DURATIONS;

interface LimitRow {
  period: LimitPeriod;
  amount: number | null;
  pending_amount: number | null;
  pending_removal: boolean;
  pending_effective_at: Date | null;
}

export type StakeCheck = { ok: true } | { ok: false; reason: "EXCLUDED" | "LIMIT_REACHED"; detail: string };

/** Effective limit right now, applying a matured pending change without writing. */
function effective(row: LimitRow, now: Date): number | null {
  if (row.pending_effective_at && row.pending_effective_at <= now) {
    return row.pending_removal ? null : row.pending_amount;
  }
  return row.amount;
}

@Injectable()
export class ResponsibleGamingService {
  /** Clock, overridable in tests. */
  now: () => Date = () => new Date();

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly db: Database,
  ) {}

  /**
   * Called by the wallet INSIDE its transaction, with the wallet row already
   * locked — so concurrent stakes can't jointly slip past a limit.
   */
  async checkStake(c: Queryable, playerId: string, currency: string, amount: number): Promise<StakeCheck> {
    const now = this.now();
    const ex = await this.activeExclusion(c, playerId, now);
    if (ex) {
      return { ok: false, reason: "EXCLUDED", detail: ex.ends_at ? `${ex.kind} until ${ex.ends_at.toISOString()}` : ex.kind };
    }
    const limits = (await c.query<LimitRow>(
      "SELECT period, amount, pending_amount, pending_removal, pending_effective_at FROM rg_stake_limits WHERE player_id = $1 AND currency = $2",
      [playerId, currency],
    )).rows;
    for (const row of limits) {
      const limit = effective(row, now);
      if (limit === null) continue;
      const used = await this.stakedInWindow(c, playerId, currency, row.period, now);
      if (used + amount > limit) {
        return { ok: false, reason: "LIMIT_REACHED", detail: `${row.period} stake limit reached` };
      }
    }
    return { ok: true };
  }

  async status(playerId: string) {
    const now = this.now();
    const currency = await this.playerCurrency(playerId);
    const rows = (await this.db.query<LimitRow>(
      "SELECT period, amount, pending_amount, pending_removal, pending_effective_at FROM rg_stake_limits WHERE player_id = $1 AND currency = $2",
      [playerId, currency],
    )).rows;
    const limits = await Promise.all(LIMIT_PERIODS.map(async (period) => {
      const row = rows.find((r) => r.period === period);
      const active = row ? effective(row, now) : null;
      const pendingOpen = row?.pending_effective_at && row.pending_effective_at > now;
      return {
        period,
        currency,
        limit: active,
        used: await this.stakedInWindow(this.db.pool, playerId, currency, period, now),
        pending: pendingOpen
          ? { limit: row!.pending_removal ? null : row!.pending_amount, effectiveAt: row!.pending_effective_at!.toISOString() }
          : null,
      };
    }));
    const ex = await this.activeExclusion(this.db.pool, playerId, now);
    return {
      limits,
      exclusion: ex ? { kind: ex.kind, endsAt: ex.ends_at?.toISOString() ?? null } : null,
    };
  }

  /**
   * Tightening (new limit, or lower than current) applies immediately and cancels
   * any pending loosening. Loosening (higher, or removal) waits LIMIT_COOLING_MS.
   */
  async setLimit(playerId: string, period: LimitPeriod, amount: number | null) {
    if (!LIMIT_PERIODS.includes(period)) throw new BadRequestException("period must be day, week or month");
    if (amount !== null && !isValidMinorAmount(amount)) throw new BadRequestException("amount must be a non-negative integer in minor units, or null");
    const currency = await this.playerCurrency(playerId);
    const now = this.now();
    await this.db.tx(async (c) => {
      const row = (await c.query<LimitRow>(
        `SELECT period, amount, pending_amount, pending_removal, pending_effective_at FROM rg_stake_limits
          WHERE player_id = $1 AND currency = $2 AND period = $3 FOR UPDATE`,
        [playerId, currency, period],
      )).rows[0];
      const current = row ? effective(row, now) : null;
      const tightening = amount !== null && (current === null || amount <= current);
      if (tightening) {
        await upsert(c, playerId, currency, period, { amount, pendingAmount: null, pendingRemoval: false, pendingAt: null });
      } else if (amount === current) {
        return; // no-op (both null)
      } else {
        await upsert(c, playerId, currency, period, {
          amount: current,
          pendingAmount: amount,
          pendingRemoval: amount === null,
          pendingAt: new Date(now.getTime() + LIMIT_COOLING_MS),
        });
      }
    });
    return this.status(playerId);
  }

  /** Irreversible from the app until it expires. */
  async exclude(playerId: string, duration: ExclusionDuration) {
    const spec = EXCLUSION_DURATIONS[duration];
    if (!spec) throw new BadRequestException(`duration must be one of ${Object.keys(EXCLUSION_DURATIONS).join(", ")}`);
    const now = this.now();
    await this.db.query(
      "INSERT INTO rg_exclusions (player_id, kind, starts_at, ends_at) VALUES ($1, $2, $3, $4)",
      [playerId, spec.kind, now, spec.ms === null ? null : new Date(now.getTime() + spec.ms)],
    );
    return this.status(playerId);
  }

  // ---------------------------------------------------------------------------

  private async activeExclusion(c: Queryable, playerId: string, now: Date) {
    return (await c.query<{ kind: string; ends_at: Date | null }>(
      `SELECT kind, ends_at FROM rg_exclusions
        WHERE player_id = $1 AND starts_at <= $2 AND (ends_at IS NULL OR ends_at > $2)
        ORDER BY ends_at DESC NULLS FIRST LIMIT 1`,
      [playerId, now],
    )).rows[0];
  }

  /** Net stakes in the rolling window: debits minus their rollbacks. */
  private async stakedInWindow(c: Queryable, playerId: string, currency: string, period: LimitPeriod, now: Date): Promise<number> {
    const r = await c.query<{ staked: number }>(
      `SELECT COALESCE(SUM(-amount), 0)::bigint AS staked FROM ledger_entries
        WHERE player_id = $1 AND currency = $2 AND kind IN ('GET_CASH', 'ROLLBACK')
          AND created_at > $3::timestamptz - $4::interval`,
      [playerId, currency, now, WINDOW_SQL[period]],
    );
    return Math.max(0, r.rows[0]?.staked ?? 0);
  }

  private async playerCurrency(playerId: string): Promise<string> {
    const r = await this.db.query<{ default_currency: string }>("SELECT default_currency FROM players WHERE id = $1", [playerId]);
    return r.rows[0]?.default_currency.trim() ?? this.config.currencies.default;
  }
}

async function upsert(
  c: pg.PoolClient, playerId: string, currency: string, period: LimitPeriod,
  v: { amount: number | null; pendingAmount: number | null; pendingRemoval: boolean; pendingAt: Date | null },
) {
  await c.query(
    `INSERT INTO rg_stake_limits (player_id, currency, period, amount, pending_amount, pending_removal, pending_effective_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT (player_id, currency, period) DO UPDATE SET
       amount = EXCLUDED.amount, pending_amount = EXCLUDED.pending_amount,
       pending_removal = EXCLUDED.pending_removal, pending_effective_at = EXCLUDED.pending_effective_at,
       updated_at = now()`,
    [playerId, currency, period, v.amount, v.pendingAmount, v.pendingRemoval, v.pendingAt],
  );
}
