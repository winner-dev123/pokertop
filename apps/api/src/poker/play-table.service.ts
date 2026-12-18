import { randomBytes } from "node:crypto";
import { ConflictException, Injectable, Logger, NotFoundException } from "@nestjs/common";
import {
  type AvatarConfig, applyAction, createTable, decideBotAction, handleTimeout, isHandInProgress, isPlayBot,
  type PlayChipBalance, PLAY_BOT_PREFIX, type PlayTableActionRequest, type PlayTableResponse, PokerRuleError,
  type PokerTableState, publicView, sanitizeAvatarConfig, seatPlayer, setSittingOut, standUp, startHand,
  takeCashOuts, topUp,
} from "@pokertop/shared";
import type pg from "pg";
import { Database, type Queryable } from "../db/database.js";
import { BUS_CHANNEL, type BusMessage } from "../realtime/realtime.bus.js";
import { type RoomDefinition, RoomsService } from "../rooms/rooms.service.js";

/** Free play chips: new players start here, and can claim a refill back to it when low. */
export const PLAY_CHIPS_START = 25_000;
export const PLAY_CHIPS_REFILL_BELOW = 5_000;
export const PLAY_CHIPS_REFILL_EVERY_MS = 60 * 60_000;

export const HUMAN_ACTION_TIMEOUT_MS = 20_000;
/** A seated player who stops polling for this long is stood up (chips returned to their balance). */
export const IDLE_STAND_UP_MS = 45_000;
/** Consecutive timeouts after which a player is sat out. */
const TIMEOUTS_TO_SIT_OUT = 2;
const NEXT_HAND_DELAY_MS = 3_500;
const AFTER_SHOWDOWN_DELAY_MS = 7_000;
/** Time for a newly seated avatar to walk in and sit before cards fly. */
const ENTRANCE_DELAY_MS = 4_500;
const BOT_THINK_MIN_MS = 900;
const BOT_THINK_MAX_MS = 2_600;
const LAST_SEEN_WRITE_MS = 10_000;

const BOT_NAMES = [
  "Aria", "Kenji", "Sofia", "Marcus", "Lena", "Diego", "Yuki", "Nadia", "Viktor", "Amara", "Leo", "Isabel",
  "Hana", "Rafael", "Ingrid", "Omar",
];

interface TableMeta {
  /** Virtual time of the last processed step; bot think times are measured from here. */
  stepAt: number;
  /** Which decision (`hand:nextSeq`) `botActAt` belongs to. */
  botKey: string | null;
  botActAt: number | null;
  /** When the next hand starts (null while a hand is running or before one is scheduled). */
  nextHandAt: number | null;
  /** Human playerId → last poll/action (epoch ms). */
  lastSeen: Record<string, number>;
  /** Human playerId → consecutive timeouts. */
  timeouts: Record<string, number>;
  botCounter: number;
}

interface Ctx {
  def: RoomDefinition;
  state: PokerTableState;
  meta: TableMeta;
  now: number;
  changed: boolean;
}

/** Uniform [0, 1) from the OS CSPRNG — used for shuffling so decks can't be predicted. */
const secureRandom = (): number => randomBytes(6).readUIntBE(0, 6) / 2 ** 48;

function hash32(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

function botPersonality(playerId: string) {
  const h = hash32(playerId);
  return { tightness: 0.3 + ((h & 0xff) / 255) * 0.45, aggression: 0.3 + (((h >> 8) & 0xff) / 255) * 0.5 };
}

/**
 * Server-authoritative play-chip No-Limit Hold'em. Each room's table lives in one Postgres row and
 * every change runs in a transaction holding that row's lock, so any API instance can serve any
 * request. There is no background ticker: bot turns, timeouts and the next deal are applied lazily
 * ("catch up to now") whenever the table is read or acted on — clients poll while watching.
 *
 * Play chips are free with no cash value. They are kept in play_chip_accounts and never touch the
 * real-money wallet, its ledger or the Seamless Wallet.
 */
@Injectable()
export class PlayTableService {
  private readonly log = new Logger("PlayTable");
  /** Clock, overridable in tests. */
  now: () => number = Date.now;

  constructor(
    private readonly db: Database,
    private readonly rooms: RoomsService,
  ) {}

  // --- Reads -------------------------------------------------------------------------------------

  async view(roomId: string, viewer: { id: string } | null): Promise<PlayTableResponse> {
    const def = this.room(roomId);
    const now = this.now();
    const row = await this.load(this.db.pool, def.id, false);
    if (row) {
      // Dry-run the catch-up on a copy; only take the row lock when something is actually due.
      const probe: Ctx = { def, state: row.state, meta: structuredClone(row.meta), now, changed: false };
      this.touch(probe, viewer?.id ?? null);
      this.advance(probe);
      if (!probe.changed) return this.respond(this.db.pool, def, row.state, row.version, viewer?.id ?? null, now);
    }
    return this.mutate(def, viewer?.id ?? null, () => undefined);
  }

  async balance(playerId: string): Promise<PlayChipBalance> {
    const acc = await this.account(this.db.pool, playerId, false);
    return this.balanceDto(acc.balance, acc.last_refill_at);
  }

  async refill(playerId: string): Promise<PlayChipBalance> {
    return this.db.tx(async (c) => {
      const acc = await this.account(c, playerId, true);
      const next = this.nextRefill(acc.balance, acc.last_refill_at);
      if (next === null) throw new ConflictException({ code: "REFILL_NOT_NEEDED", message: "Refills are for balances below 5,000" });
      if (next > this.now()) throw new ConflictException({ code: "REFILL_TOO_SOON", message: "Next refill is not available yet" });
      await c.query(
        "UPDATE play_chip_accounts SET balance = $2, last_refill_at = now(), updated_at = now() WHERE player_id = $1",
        [playerId, PLAY_CHIPS_START],
      );
      return this.balanceDto(PLAY_CHIPS_START, new Date());
    });
  }

  // --- Player commands ---------------------------------------------------------------------------

  sit(roomId: string, player: { id: string; nickname: string }, seat: number, buyIn: number): Promise<PlayTableResponse> {
    const def = this.room(roomId);
    return this.mutate(def, player.id, async (ctx, c) => {
      if (ctx.state.seats.some((s) => s?.playerId === player.id)) {
        throw new PokerRuleError("ALREADY_SEATED", "You are already seated at this table");
      }
      const acc = await this.account(c, player.id, true);
      if (acc.balance < buyIn) throw new ConflictException({ code: "INSUFFICIENT_PLAY_CHIPS", message: "Not enough play chips" });
      ctx.state = seatPlayer(ctx.state, seat, { playerId: player.id, name: player.nickname, isBot: false, buyIn });
      await c.query("UPDATE play_chip_accounts SET balance = balance - $2, updated_at = now() WHERE player_id = $1", [player.id, buyIn]);
      ctx.meta.lastSeen[player.id] = ctx.now;
      ctx.meta.timeouts[player.id] = 0;
      this.holdNextHandForEntrance(ctx);
      ctx.changed = true;
    });
  }

  act(roomId: string, playerId: string, action: PlayTableActionRequest): Promise<PlayTableResponse> {
    const def = this.room(roomId);
    return this.mutate(def, playerId, (ctx) => {
      const seat = this.seatOf(ctx.state, playerId);
      ctx.state = applyAction(ctx.state, seat, action, ctx.now);
      ctx.meta.stepAt = ctx.now;
      ctx.meta.timeouts[playerId] = 0;
      ctx.changed = true;
    });
  }

  leave(roomId: string, playerId: string): Promise<PlayTableResponse> {
    const def = this.room(roomId);
    return this.mutate(def, playerId, (ctx) => {
      const seat = this.seatOf(ctx.state, playerId);
      if (ctx.state.seats[seat]!.leaving) return;
      ctx.state = standUp(ctx.state, seat, ctx.now);
      ctx.meta.stepAt = ctx.now;
      ctx.changed = true;
    });
  }

  topUp(roomId: string, playerId: string, amount: number): Promise<PlayTableResponse> {
    const def = this.room(roomId);
    return this.mutate(def, playerId, async (ctx, c) => {
      const seat = this.seatOf(ctx.state, playerId);
      const acc = await this.account(c, playerId, true);
      if (acc.balance < amount) throw new ConflictException({ code: "INSUFFICIENT_PLAY_CHIPS", message: "Not enough play chips" });
      ctx.state = topUp(ctx.state, seat, amount);
      await c.query("UPDATE play_chip_accounts SET balance = balance - $2, updated_at = now() WHERE player_id = $1", [playerId, amount]);
      ctx.changed = true;
    });
  }

  setSittingOut(roomId: string, playerId: string, sittingOut: boolean): Promise<PlayTableResponse> {
    const def = this.room(roomId);
    return this.mutate(def, playerId, (ctx) => {
      const seat = this.seatOf(ctx.state, playerId);
      ctx.state = setSittingOut(ctx.state, seat, sittingOut);
      ctx.meta.timeouts[playerId] = 0;
      if (!sittingOut) this.holdNextHandForEntrance(ctx, 1_500);
      ctx.changed = true;
    });
  }

  // --- Core --------------------------------------------------------------------------------------

  private async mutate(
    def: RoomDefinition,
    viewerId: string | null,
    fn: (ctx: Ctx, c: pg.PoolClient) => void | Promise<void>,
  ): Promise<PlayTableResponse> {
    try {
      return await this.db.tx(async (c) => {
        const now = this.now();
        let row = await this.load(c, def.id, true);
        let created = false;
        if (!row) {
          await c.query(
            "INSERT INTO poker_tables (room_id, state, meta) VALUES ($1, $2, $3) ON CONFLICT (room_id) DO NOTHING",
            [def.id, JSON.stringify(createTable(this.tableConfig(def))), JSON.stringify(this.newMeta(now))],
          );
          row = (await this.load(c, def.id, true))!;
          created = true;
        }
        const ctx: Ctx = { def, state: row.state, meta: row.meta, now, changed: created };
        this.touch(ctx, viewerId);
        this.advance(ctx);
        await fn(ctx, c);
        this.advance(ctx);
        await this.settleCashOuts(ctx, c);
        let version = row.version;
        if (ctx.changed) {
          version += 1;
          await c.query(
            "UPDATE poker_tables SET state = $2, meta = $3, version = $4, updated_at = now() WHERE room_id = $1",
            [def.id, JSON.stringify(ctx.state), JSON.stringify(ctx.meta), version],
          );
          const note: BusMessage = { t: "tb", r: def.id, v: version };
          await c.query("SELECT pg_notify($1, $2)", [BUS_CHANNEL, JSON.stringify(note)]); // delivered on commit
        }
        return this.respond(c, def, ctx.state, version, viewerId, now);
      });
    } catch (err) {
      if (err instanceof PokerRuleError) throw new ConflictException({ code: err.code, message: err.message });
      throw err;
    }
  }

  /** Record that a seated human is still here (throttled so idle polling rarely writes). */
  private touch(ctx: Ctx, viewerId: string | null): void {
    if (!viewerId || !ctx.state.seats.some((s) => s?.playerId === viewerId)) return;
    if (ctx.now - (ctx.meta.lastSeen[viewerId] ?? 0) < LAST_SEEN_WRITE_MS) return;
    ctx.meta.lastSeen[viewerId] = ctx.now;
    ctx.changed = true;
  }

  /** Catch the table up to `ctx.now`: idle humans, bot turns, timeouts, bots joining/leaving, next deal. */
  private advance(ctx: Ctx): void {
    const { meta, now } = ctx;
    // Players who closed the tab: stand them up (folds them if they're in a hand).
    ctx.state.seats.forEach((s, i) => {
      if (!s || s.isBot || s.leaving) return;
      const seen = meta.lastSeen[s.playerId];
      if (seen === undefined) {
        meta.lastSeen[s.playerId] = now;
        ctx.changed = true;
      } else if (now - seen > IDLE_STAND_UP_MS) {
        ctx.state = standUp(ctx.state, i, now);
        ctx.changed = true;
      }
    });

    for (let guard = 0; guard < 400; guard++) {
      const state = ctx.state;
      if (isHandInProgress(state) && state.toAct !== null) {
        const seatIndex = state.toAct;
        const seat = state.seats[seatIndex]!;
        if (seat.isBot) {
          const key = `${state.handNumber}:${state.nextSeq}`;
          if (meta.botKey !== key) {
            meta.botKey = key;
            meta.botActAt = meta.stepAt + BOT_THINK_MIN_MS + Math.random() * (BOT_THINK_MAX_MS - BOT_THINK_MIN_MS);
            ctx.changed = true;
          }
          if (now < meta.botActAt!) return;
          const t = meta.botActAt!;
          const action = decideBotAction(state, seatIndex, Math.random, botPersonality(seat.playerId));
          ctx.state = applyAction(state, seatIndex, action, t);
          meta.stepAt = t;
          ctx.changed = true;
          continue;
        }
        if (state.actionDeadline !== null && now >= state.actionDeadline) {
          const t = state.actionDeadline;
          ctx.state = handleTimeout(state, t);
          const n = (meta.timeouts[seat.playerId] ?? 0) + 1;
          meta.timeouts[seat.playerId] = n;
          if (n >= TIMEOUTS_TO_SIT_OUT) ctx.state = setSittingOut(ctx.state, seatIndex, true);
          meta.stepAt = t;
          ctx.changed = true;
          continue;
        }
        return;
      }
      if (isHandInProgress(state)) return; // defensive: in progress without anyone to act

      // --- Between hands ---
      if (meta.nextHandAt === null) {
        meta.nextHandAt = meta.stepAt + (state.street === "showdown" ? AFTER_SHOWDOWN_DELAY_MS : NEXT_HAND_DELAY_MS);
        ctx.changed = true;
      }
      this.manageBots(ctx);
      const activeHumans = ctx.state.seats.filter((s) => s && !s.isBot && !s.sittingOut && !s.leaving && s.stack > 0).length;
      const eligible = ctx.state.seats.filter((s) => s && !s.sittingOut && !s.leaving && s.stack > 0).length;
      // Bots don't play among themselves: hands run only while a real player is in.
      if (activeHumans === 0 || eligible < 2 || now < meta.nextHandAt) return;
      // Never deal far in the past (keeps the new action clock honest after a quiet period).
      const t = Math.max(meta.nextHandAt, now - 1_000);
      ctx.state = startHand(ctx.state, secureRandom, t);
      meta.nextHandAt = null;
      meta.botKey = null;
      meta.stepAt = t;
      ctx.changed = true;
    }
    this.log.warn(`advance guard hit for ${ctx.def.id}`);
  }

  /** Between hands: keep one seat free for newcomers, fill the rest with bots, rebuy busted bots. */
  private manageBots(ctx: Ctx): void {
    const { state } = ctx;
    const cfg = state.config;
    const target = cfg.maxSeats - 1;
    const occupied = state.seats.filter(Boolean).length;
    if (occupied > target) {
      // Table full: the bot with the smallest stack leaves to make room.
      let pick = -1;
      state.seats.forEach((s, i) => {
        if (s?.isBot && (pick < 0 || s.stack < state.seats[pick]!.stack)) pick = i;
      });
      if (pick >= 0) {
        ctx.state = standUp(ctx.state, pick, ctx.now);
        ctx.changed = true;
      }
    } else if (occupied < target) {
      const empty = state.seats.map((s, i) => (s ? -1 : i)).filter((i) => i >= 0);
      const used = new Set(state.seats.filter(Boolean).map((s) => s!.name));
      for (let k = 0; k < target - occupied && empty.length; k++) {
        const seat = empty.splice(Math.floor(Math.random() * empty.length), 1)[0]!;
        const free = BOT_NAMES.filter((n) => !used.has(n));
        const name = free[Math.floor(Math.random() * free.length)] ?? `Bot ${ctx.meta.botCounter + 1}`;
        used.add(name);
        ctx.meta.botCounter += 1;
        ctx.state = seatPlayer(ctx.state, seat, {
          playerId: `${PLAY_BOT_PREFIX}${ctx.def.id}:${ctx.meta.botCounter}`, name, isBot: true, buyIn: cfg.maxBuyIn,
        });
      }
      ctx.changed = true;
      // New arrivals walk to their chairs before the deal.
      this.holdNextHandForEntrance(ctx);
    }
    ctx.state.seats.forEach((s, i) => {
      if (s?.isBot && !s.leaving && s.stack < cfg.bigBlind * 10) {
        ctx.state = topUp(ctx.state, i, cfg.maxBuyIn - s.stack);
        ctx.changed = true;
      }
    });
  }

  private holdNextHandForEntrance(ctx: Ctx, ms = ENTRANCE_DELAY_MS): void {
    if (isHandInProgress(ctx.state)) return;
    ctx.meta.nextHandAt = Math.max(ctx.meta.nextHandAt ?? 0, ctx.now + ms);
  }

  /** Credit chips of humans who left the table back to their play-chip balance (same transaction). */
  private async settleCashOuts(ctx: Ctx, c: Queryable): Promise<void> {
    const { state, cashOuts } = takeCashOuts(ctx.state);
    if (cashOuts.length === 0) return;
    ctx.state = state;
    ctx.changed = true;
    for (const co of cashOuts) {
      delete ctx.meta.lastSeen[co.playerId];
      delete ctx.meta.timeouts[co.playerId];
      if (isPlayBot(co.playerId) || co.amount <= 0) continue;
      await c.query(
        `INSERT INTO play_chip_accounts (player_id, balance) VALUES ($1, $2)
         ON CONFLICT (player_id) DO UPDATE SET balance = play_chip_accounts.balance + EXCLUDED.balance, updated_at = now()`,
        [co.playerId, co.amount],
      );
    }
  }

  private async respond(
    q: Queryable, def: RoomDefinition, state: PokerTableState, version: number, viewerId: string | null, now: number,
  ): Promise<PlayTableResponse> {
    const seatIdx = viewerId ? state.seats.findIndex((s) => s?.playerId === viewerId) : -1;
    const humans = state.seats.filter((s) => s && !s.isBot).map((s) => s!.playerId);
    const avatars: Record<string, AvatarConfig> = {};
    if (humans.length) {
      const { rows } = await q.query<{ player_id: string; config: unknown }>(
        "SELECT player_id, config FROM avatars WHERE player_id = ANY($1::uuid[])", [humans],
      );
      for (const r of rows) {
        try {
          avatars[r.player_id] = sanitizeAvatarConfig(r.config);
        } catch {
          /* fall back to a stand-in on the client */
        }
      }
    }
    const playChips = viewerId ? (await this.account(q, viewerId, false)).balance : null;
    return {
      roomId: def.id,
      version,
      serverTime: now,
      stakes: def.stakes,
      view: publicView(state, seatIdx >= 0 ? seatIdx : null),
      avatars,
      playChips,
    };
  }

  // --- Helpers -----------------------------------------------------------------------------------

  private room(roomId: string): RoomDefinition {
    const def = this.rooms.get(roomId);
    if (!def) throw new NotFoundException({ code: "ROOM_NOT_FOUND", message: "Room not found" });
    return def;
  }

  private tableConfig(def: RoomDefinition) {
    return {
      maxSeats: def.maxSeats, smallBlind: def.stakes.smallBlind, bigBlind: def.stakes.bigBlind,
      minBuyIn: def.stakes.minBuyIn, maxBuyIn: def.stakes.maxBuyIn, actionTimeoutMs: HUMAN_ACTION_TIMEOUT_MS,
    };
  }

  private newMeta(now: number): TableMeta {
    return { stepAt: now, botKey: null, botActAt: null, nextHandAt: null, lastSeen: {}, timeouts: {}, botCounter: 0 };
  }

  private seatOf(state: PokerTableState, playerId: string): number {
    const i = state.seats.findIndex((s) => s?.playerId === playerId);
    if (i < 0) throw new PokerRuleError("SEAT_EMPTY", "You are not seated at this table");
    return i;
  }

  private async load(q: Queryable, roomId: string, lock: boolean) {
    const { rows } = await q.query<{ state: PokerTableState; meta: TableMeta; version: number }>(
      `SELECT state, meta, version FROM poker_tables WHERE room_id = $1${lock ? " FOR UPDATE" : ""}`, [roomId],
    );
    return rows[0];
  }

  private async account(q: Queryable, playerId: string, lock: boolean) {
    await q.query(
      "INSERT INTO play_chip_accounts (player_id, balance) VALUES ($1, $2) ON CONFLICT (player_id) DO NOTHING",
      [playerId, PLAY_CHIPS_START],
    );
    const { rows } = await q.query<{ balance: number; last_refill_at: Date }>(
      `SELECT balance, last_refill_at FROM play_chip_accounts WHERE player_id = $1${lock ? " FOR UPDATE" : ""}`, [playerId],
    );
    return rows[0]!;
  }

  private nextRefill(balance: number, lastRefill: Date): number | null {
    if (balance >= PLAY_CHIPS_REFILL_BELOW) return null;
    return lastRefill.getTime() + PLAY_CHIPS_REFILL_EVERY_MS;
  }

  private balanceDto(balance: number, lastRefill: Date): PlayChipBalance {
    const next = this.nextRefill(balance, lastRefill);
    return { balance, nextRefillAt: next === null ? null : new Date(next).toISOString() };
  }
}
