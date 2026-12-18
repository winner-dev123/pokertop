import { BadRequestException, Body, Controller, Get, Inject, NotFoundException, Post, UseGuards } from "@nestjs/common";
import { APP_CONFIG, type AppConfig } from "../config/config.js";
import { StaffService } from "../admin/staff.js";
import { NICKNAME, PlayersService } from "../players/players.service.js";
import { AuthGuard, CurrentPlayer } from "./auth.guard.js";
import { type AuthenticatedPlayer, AuthService } from "./auth.service.js";

@Controller()
export class AuthController {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly auth: AuthService,
    private readonly players: PlayersService,
    private readonly staff: StaffService,
  ) {}

  /**
   * DEVELOPMENT ONLY guest login. Production identity (email/OAuth, KYC, age and
   * jurisdiction checks) is a separate milestone; config refuses this in prod.
   */
  @Post("auth/guest")
  async guest(@Body() body: { nickname?: unknown }) {
    if (!this.config.auth.devGuest) throw new NotFoundException();
    const nickname = typeof body?.nickname === "string" ? body.nickname.trim() : "";
    if (!NICKNAME.test(nickname)) {
      throw new BadRequestException("Nickname must be 3–20 characters: letters, numbers, spaces, - or _");
    }
    const player = await this.players.create(nickname, { devSeed: this.config.auth.devGuestStartingBalance });
    const token = await this.auth.issue({ id: player.id, nickname: player.nickname });
    return { token, player: { id: player.id, nickname: player.nickname, currency: player.currency } };
  }

  @Get("me")
  @UseGuards(AuthGuard)
  async me(@CurrentPlayer() who: AuthenticatedPlayer) {
    const [p, staffRoles] = await Promise.all([this.players.get(who.id), this.staff.roles(who.id)]);
    return { id: p.id, nickname: p.nickname, currency: p.currency, staffRoles };
  }
}
