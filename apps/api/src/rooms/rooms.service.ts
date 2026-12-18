import { Controller, Get, Injectable } from "@nestjs/common";
import type { ArenaId, PlayTableStakes } from "@pokertop/shared";
import { Database } from "../db/database.js";

export interface RoomDefinition {
  id: string;
  arenaId: ArenaId;
  name: string;
  maxSeats: 6 | 9;
  /** Competitive policy: false = standardized-expression mode, applied equally to everyone. */
  facialTrackingAllowed: boolean;
  /** Play-chip stakes (free chips with no cash value). */
  stakes: PlayTableStakes;
}

const stakes = (smallBlind: number, bigBlind: number): PlayTableStakes => ({
  smallBlind, bigBlind, minBuyIn: bigBlind * 20, maxBuyIn: bigBlind * 100,
});

/**
 * Play-chip rooms: avatar presence, face animation and a server-run No-Limit Hold'em table played
 * for free play chips. Real-money poker is not hosted here — it stays with the provider.
 */
const ROOMS: readonly RoomDefinition[] = [
  { id: "sandbox-manhattan-6", arenaId: "manhattan-penthouse", name: "Penthouse Lounge", maxSeats: 6, facialTrackingAllowed: true, stakes: stakes(25, 50) },
  { id: "sandbox-manhattan-9", arenaId: "manhattan-penthouse", name: "Penthouse Full Ring", maxSeats: 9, facialTrackingAllowed: true, stakes: stakes(50, 100) },
  { id: "sandbox-tokyo-6", arenaId: "tokyo-cyber-nexus", name: "Nexus Six", maxSeats: 6, facialTrackingAllowed: true, stakes: stakes(100, 200) },
  { id: "sandbox-underground-6", arenaId: "the-underground", name: "The Vault", maxSeats: 6, facialTrackingAllowed: true, stakes: stakes(200, 400) },
  { id: "sandbox-championship-9", arenaId: "world-championship", name: "Championship Rehearsal (standardized expressions)", maxSeats: 9, facialTrackingAllowed: false, stakes: stakes(100, 200) },
];

@Injectable()
export class RoomsService {
  constructor(private readonly db: Database) {}

  get(id: string): RoomDefinition | undefined {
    return ROOMS.find((r) => r.id === id);
  }

  all(): readonly RoomDefinition[] {
    return ROOMS;
  }

  /** Rooms with live counts: `players` seated at the table (bots included), `watching` connected viewers. */
  async list() {
    const [tables, presence] = await Promise.all([
      this.db.query<{ room_id: string; seated: number; humans: number }>(
        `SELECT room_id,
                count(*) FILTER (WHERE s.value <> 'null'::jsonb)::int AS seated,
                count(*) FILTER (WHERE s.value <> 'null'::jsonb AND (s.value->>'isBot')::boolean = false)::int AS humans
           FROM poker_tables, jsonb_array_elements(state->'seats') s GROUP BY room_id`,
      ),
      this.db.query<{ room_id: string; n: number }>(
        "SELECT room_id, count(*)::int AS n FROM realtime_presence WHERE seen_at >= now() - interval '60 seconds' GROUP BY room_id",
      ),
    ]);
    const t = new Map(tables.rows.map((r) => [r.room_id, r]));
    const p = new Map(presence.rows.map((r) => [r.room_id, r.n]));
    return ROOMS.map((r) => ({
      ...r,
      players: t.get(r.id)?.seated ?? 0,
      humans: t.get(r.id)?.humans ?? 0,
      watching: p.get(r.id) ?? 0,
    }));
  }
}

@Controller("rooms")
export class RoomsController {
  constructor(private readonly rooms: RoomsService) {}
  @Get()
  list() {
    return this.rooms.list();
  }
}
