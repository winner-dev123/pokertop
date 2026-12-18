import { Inject, Injectable, NotFoundException } from "@nestjs/common";
import type pg from "pg";
import { APP_CONFIG, type AppConfig } from "../config/config.js";
import { isUuid } from "../common/crypto.js";
import { Database } from "../db/database.js";
import { WalletService } from "../wallet/wallet.service.js";

export interface Player {
  id: string;
  nickname: string;
  currency: string;
  status: string;
}

export const NICKNAME = /^[A-Za-z0-9_][A-Za-z0-9_ -]{1,18}[A-Za-z0-9_]$/;

@Injectable()
export class PlayersService {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly db: Database,
    private readonly wallet: WalletService,
  ) {}

  /** Create a player with a wallet in the default currency (+ optional dev seed). */
  async create(nickname: string, opts: { devSeed?: number } = {}): Promise<Player> {
    return this.db.tx((c) => this.createWithin(c, nickname, opts));
  }

  /** Create inside the caller's transaction (e.g. together with an account row). */
  async createWithin(c: pg.PoolClient, nickname: string, opts: { devSeed?: number } = {}): Promise<Player> {
    const currency = this.config.currencies.default;
    const p = await c.query<{ id: string }>(
      "INSERT INTO players (nickname, default_currency) VALUES ($1, $2) RETURNING id",
      [nickname, currency],
    );
    const id = p.rows[0]!.id;
    await c.query("INSERT INTO wallets (player_id, currency) VALUES ($1, $2)", [id, currency]);
    if (opts.devSeed && opts.devSeed > 0) {
      await this.wallet.applyInternal(c, {
        playerId: id, currency, kind: "DEV_SEED", delta: opts.devSeed, metadata: { note: "development play balance" },
      });
    }
    return { id, nickname, currency, status: "active" };
  }

  async get(id: string): Promise<Player> {
    if (!isUuid(id)) throw new NotFoundException();
    const r = await this.db.query<{ id: string; nickname: string; default_currency: string; status: string }>(
      "SELECT id, nickname, default_currency, status FROM players WHERE id = $1",
      [id],
    );
    const row = r.rows[0];
    if (!row) throw new NotFoundException();
    return { id: row.id, nickname: row.nickname, currency: row.default_currency.trim(), status: row.status };
  }
}
