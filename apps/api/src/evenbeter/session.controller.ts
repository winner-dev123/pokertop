import { Controller, HttpCode, Post, UseGuards } from "@nestjs/common";
import { AuthGuard, CurrentPlayer } from "../auth/auth.guard.js";
import type { AuthenticatedPlayer } from "../auth/auth.service.js";
import { PlayersService } from "../players/players.service.js";
import { EvenbeterSessionService } from "./session.service.js";

@Controller("evenbeter")
export class EvenbeterSessionController {
  constructor(
    private readonly sessions: EvenbeterSessionService,
    private readonly players: PlayersService,
  ) {}

  /** Launch the official Evenbeter client for the authenticated player. */
  @Post("session")
  @HttpCode(200)
  @UseGuards(AuthGuard)
  async create(@CurrentPlayer() who: AuthenticatedPlayer) {
    const p = await this.players.get(who.id);
    return this.sessions.createSession({ id: p.id, nickname: p.nickname, currency: p.currency });
  }
}
