import { Controller, Get, Injectable } from "@nestjs/common";
import type { ArenaId } from "@pokertop/shared";

export interface RoomDefinition {
  id: string;
  arenaId: ArenaId;
  name: string;
  maxSeats: 6 | 9;
  /** Competitive policy: false = standardized-expression mode, applied equally to everyone. */
  facialTrackingAllowed: boolean;
}

/**
 * Social / sandbox rooms. These carry avatar presence and animation only — they
 * hold no poker state. Real tables come from the provider once its table-state
 * API is available.
 */
const ROOMS: readonly RoomDefinition[] = [
  { id: "sandbox-manhattan-6", arenaId: "manhattan-penthouse", name: "Penthouse Lounge", maxSeats: 6, facialTrackingAllowed: true },
  { id: "sandbox-manhattan-9", arenaId: "manhattan-penthouse", name: "Penthouse Full Ring", maxSeats: 9, facialTrackingAllowed: true },
  { id: "sandbox-tokyo-6", arenaId: "tokyo-cyber-nexus", name: "Nexus Six", maxSeats: 6, facialTrackingAllowed: true },
  { id: "sandbox-underground-6", arenaId: "the-underground", name: "The Vault", maxSeats: 6, facialTrackingAllowed: true },
  { id: "sandbox-championship-9", arenaId: "world-championship", name: "Championship Rehearsal (standardized expressions)", maxSeats: 9, facialTrackingAllowed: false },
];

@Injectable()
export class RoomsService {
  private readonly occupancy = new Map<string, number>();

  get(id: string): RoomDefinition | undefined {
    return ROOMS.find((r) => r.id === id);
  }

  setOccupancy(id: string, n: number): void {
    this.occupancy.set(id, n);
  }

  list() {
    return ROOMS.map((r) => ({ ...r, players: this.occupancy.get(r.id) ?? 0 }));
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
