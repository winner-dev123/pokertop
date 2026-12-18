import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import type pg from "pg";
import { isUuid } from "../common/crypto.js";
import { APP_CONFIG, type AppConfig } from "../config/config.js";
import { Database, isUniqueViolation } from "../db/database.js";
import { ResponsibleGamingService } from "../responsible-gaming/responsible-gaming.service.js";
import { type WalletFailure, WalletService } from "../wallet/wallet.service.js";
import type { StaffContext } from "./staff.js";

export type PlayerStatus = "active" | "suspended" | "self_excluded" | "closed";
/** Statuses staff may set. self_excluded belongs to the player's own RG choices and is never set or lifted here. */
export type StaffSettableStatus = "active" | "suspended" | "closed";

const IDEMPOTENCY_KEY = /^[A-Za-z0-9_-]{8,100}$/;

export interface AuditEntry {
  id: string;
  at: string;
  actor: string;
  action: string;
  targetPlayerId: string | null;
  targetNickname: string | null;
  reason: string;
  details: Record<string, unknown>;
}

export function parseReason(v: unknown): string {
  const r = typeof v === "string" ? v.trim() : "";
  if (r.length < 5 || r.length > 500) throw new BadRequestException("A reason of 5–500 characters is required");
  return r;
}

@Injectable()
export class AdminService {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly db: Database,
    private readonly wallet: WalletService,
    private readonly rg: ResponsibleGamingService,
  ) {}

  /** Empty query → newest players. UUID → exact id. Otherwise email prefix or nickname substring. */
  async search(rawQuery: unknown) {
    const q = typeof rawQuery === "string" ? rawQuery.trim().slice(0, 100) : "";
    const cols = `p.id, p.nickname, p.status, p.created_at, a.email, a.email_verified_at`;
    const from = `FROM players p LEFT JOIN accounts a ON a.player_id = p.id`;
    let r: pg.QueryResult<SearchRow>;
    if (!q) {
      r = await this.db.query<SearchRow>(`SELECT ${cols} ${from} ORDER BY p.created_at DESC LIMIT 25`);
    } else if (isUuid(q as unknown)) {
      r = await this.db.query<SearchRow>(`SELECT ${cols} ${from} WHERE p.id = $1`, [q]);
    } else {
      const like = q.replace(/[\\%_]/g, (c) => `\\${c}`);
      r = await this.db.query<SearchRow>(
        `SELECT ${cols} ${from}
          WHERE a.email LIKE $1 ESCAPE '\\' OR p.nickname ILIKE $2 ESCAPE '\\'
          ORDER BY (a.email = $3) DESC NULLS LAST, p.created_at DESC LIMIT 25`,
        [`${like.toLowerCase()}%`, `%${like}%`, q.toLowerCase()],
      );
    }
    return r.rows.map((x) => ({
      id: x.id, nickname: x.nickname, status: x.status, createdAt: x.created_at.toISOString(),
      email: x.email, emailVerified: !!x.email_verified_at,
    }));
  }

  async player(id: string) {
    if (!isUuid(id)) throw new NotFoundException("Player not found");
    const r = await this.db.query<PlayerRow>(
      `SELECT p.id, p.nickname, p.status, p.default_currency, p.created_at,
              a.email, a.email_verified_at, a.date_of_birth::text AS date_of_birth, a.country, a.password_changed_at
         FROM players p LEFT JOIN accounts a ON a.player_id = p.id WHERE p.id = $1`,
      [id],
    );
    const p = r.rows[0];
    if (!p) throw new NotFoundException("Player not found");
    const [wallets, transactions, responsibleGaming, roles, audit] = await Promise.all([
      this.wallet.listWallets(id),
      this.wallet.listTransactions(id, 50),
      this.rg.status(id),
      this.db.query<{ role: string }>("SELECT role FROM staff_roles WHERE player_id = $1 ORDER BY role", [id]),
      this.audit({ targetPlayerId: id, limit: 50 }),
    ]);
    return {
      id: p.id,
      nickname: p.nickname,
      status: p.status,
      currency: p.default_currency.trim(),
      createdAt: p.created_at.toISOString(),
      account: p.email === null ? null : {
        email: p.email,
        emailVerifiedAt: p.email_verified_at?.toISOString() ?? null,
        dateOfBirth: p.date_of_birth,
        country: p.country,
        passwordChangedAt: p.password_changed_at?.toISOString() ?? null,
      },
      wallets,
      transactions,
      responsibleGaming,
      staffRoles: roles.rows.map((x) => x.role),
      audit,
    };
  }

  /**
   * active ⇄ suspended (support/admin); active|suspended → closed (admin, zero balance only).
   * Leaving "active" also bumps session_epoch so the player's sessions end at once.
   */
  async setStatus(staff: StaffContext, targetId: string, rawStatus: unknown, rawReason: unknown, ip: string) {
    const status = rawStatus as StaffSettableStatus;
    if (!["active", "suspended", "closed"].includes(status)) throw new BadRequestException("status must be active, suspended or closed");
    if (status === "closed" && !staff.permissions.includes("players:close")) {
      throw new ForbiddenException("Only admins can close accounts");
    }
    const reason = parseReason(rawReason);
    this.forbidSelf(staff, targetId);

    await this.db.tx(async (c) => {
      const row = (await c.query<{ status: PlayerStatus }>("SELECT status FROM players WHERE id = $1 FOR UPDATE", [targetId])).rows[0];
      if (!row) throw new NotFoundException("Player not found");
      const from = row.status;
      if (from === status) throw new ConflictException(`Player is already ${status}`);
      if (from === "closed") throw new ConflictException("Closed accounts can't be reopened");
      if (from === "self_excluded") throw new ConflictException("Self-excluded players can't have their status changed by staff");
      if (status === "closed") {
        const funded = await c.query("SELECT 1 FROM wallets WHERE player_id = $1 AND balance > 0 LIMIT 1", [targetId]);
        if (funded.rowCount) throw new ConflictException("Settle the remaining balance before closing this account");
      }
      await c.query(
        `UPDATE players SET status = $2, session_epoch = session_epoch + CASE WHEN $2 = 'active' THEN 0 ELSE 1 END WHERE id = $1`,
        [targetId, status],
      );
      await this.writeAudit(c, staff, `player.status.${status}`, targetId, reason, { from, to: status }, ip);
    });
    return this.player(targetId);
  }

  /** Signed amount in minor units. Capped by ADMIN_MAX_ADJUSTMENT_MINOR. */
  async adjust(staff: StaffContext, targetId: string, body: AdjustInput, ip: string) {
    if (!isUuid(targetId)) throw new NotFoundException("Player not found");
    const amount = body?.amount;
    if (typeof amount !== "number" || !Number.isSafeInteger(amount) || amount === 0) {
      throw new BadRequestException("amount must be a non-zero integer in minor units (negative to debit)");
    }
    const max = this.config.admin.maxAdjustmentMinor;
    if (Math.abs(amount) > max) throw new BadRequestException(`Adjustments are limited to ${max} minor units each`);
    const currency = typeof body?.currency === "string" ? body.currency.trim().toUpperCase() : "";
    if (!this.config.currencies.enabled.includes(currency)) throw new BadRequestException("Unsupported currency");
    const key = typeof body?.idempotencyKey === "string" ? body.idempotencyKey : "";
    if (!IDEMPOTENCY_KEY.test(key)) throw new BadRequestException("idempotencyKey must be 8–100 characters [A-Za-z0-9_-]");
    const reason = parseReason(body?.reason);
    this.forbidSelf(staff, targetId);

    let outcome;
    try {
      outcome = await this.db.tx(async (c) => {
        const o = await this.wallet.adjustWithin(c, {
          playerId: targetId, currency, delta: amount, idempotencyKey: key,
          metadata: { by: staff.id, reason },
        });
        if (o.ok && !o.duplicate) {
          await this.writeAudit(c, staff, "wallet.adjust", targetId, reason, { currency, amount, balanceAfter: o.balance, idempotencyKey: key }, ip);
        }
        return o;
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw new ConflictException("This idempotency key was already used for a different adjustment");
      throw err;
    }
    if (!outcome.ok) throw adjustmentError(outcome.reason);
    return { balance: outcome.balance, currency, duplicate: outcome.duplicate };
  }

  async audit(opts: { targetPlayerId?: string; limit?: number; before?: string } = {}): Promise<AuditEntry[]> {
    const limit = Math.min(Math.max(Number(opts.limit) || 50, 1), 200);
    const before = opts.before && /^\d{1,18}$/.test(opts.before) ? opts.before : null;
    const r = await this.db.query<AuditRow>(
      `SELECT l.id, l.created_at, l.actor_label, l.action, l.target_player_id, p.nickname AS target_nickname, l.reason, l.details
         FROM admin_audit_log l LEFT JOIN players p ON p.id = l.target_player_id
        WHERE ($1::uuid IS NULL OR l.target_player_id = $1) AND ($2::bigint IS NULL OR l.id < $2)
        ORDER BY l.id DESC LIMIT $3`,
      [opts.targetPlayerId ?? null, before, limit],
    );
    return r.rows.map((x) => ({
      id: String(x.id), at: x.created_at.toISOString(), actor: x.actor_label, action: x.action,
      targetPlayerId: x.target_player_id, targetNickname: x.target_nickname, reason: x.reason, details: x.details,
    }));
  }

  async reconciliation() {
    const mismatches = await this.wallet.findLedgerMismatches();
    return { at: new Date().toISOString(), ok: mismatches.length === 0, mismatches };
  }

  // ---------------------------------------------------------------------------

  private forbidSelf(staff: StaffContext, targetId: string): void {
    if (staff.id === targetId) throw new ForbiddenException("Staff can't perform this action on their own account");
  }

  private async writeAudit(
    c: pg.PoolClient, staff: StaffContext, action: string, targetId: string, reason: string,
    details: Record<string, unknown>, ip: string,
  ): Promise<void> {
    await c.query(
      `INSERT INTO admin_audit_log (actor_player_id, actor_label, action, target_player_id, reason, details, ip)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [staff.id, staff.nickname, action, targetId, reason, JSON.stringify(details), ip || null],
    );
  }
}

export interface AdjustInput {
  amount?: unknown;
  currency?: unknown;
  reason?: unknown;
  idempotencyKey?: unknown;
}

function adjustmentError(reason: WalletFailure) {
  switch (reason) {
    case "PLAYER_NOT_FOUND": return new NotFoundException("Player not found");
    case "WALLET_NOT_FOUND": return new BadRequestException("The player has no wallet in this currency");
    case "INSUFFICIENT_FUNDS": return new ConflictException("Debit would make the balance negative");
    case "TX_CONFLICT": return new ConflictException("This idempotency key was already used for a different adjustment");
    default: return new BadRequestException(`Adjustment rejected (${reason})`);
  }
}

interface SearchRow { id: string; nickname: string; status: string; created_at: Date; email: string | null; email_verified_at: Date | null }
interface PlayerRow {
  id: string; nickname: string; status: PlayerStatus; default_currency: string; created_at: Date;
  email: string | null; email_verified_at: Date | null; date_of_birth: string | null; country: string | null; password_changed_at: Date | null;
}
interface AuditRow {
  id: number; created_at: Date; actor_label: string; action: string; target_player_id: string | null;
  target_nickname: string | null; reason: string; details: Record<string, unknown>;
}
