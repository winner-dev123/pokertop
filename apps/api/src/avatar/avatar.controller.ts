import { Body, Controller, Get, Put, UseGuards } from "@nestjs/common";
import { type AvatarConfig, DEFAULT_AVATAR, sanitizeAvatarConfig } from "@pokertop/shared";
import { AuthGuard, CurrentPlayer } from "../auth/auth.guard.js";
import type { AuthenticatedPlayer } from "../auth/auth.service.js";
import { Database } from "../db/database.js";

@Controller("avatar")
@UseGuards(AuthGuard)
export class AvatarController {
  constructor(private readonly db: Database) {}

  @Get()
  async get(@CurrentPlayer() who: AuthenticatedPlayer): Promise<AvatarConfig> {
    const r = await this.db.query<{ config: unknown }>("SELECT config FROM avatars WHERE player_id = $1", [who.id]);
    return r.rows[0] ? sanitizeAvatarConfig(r.rows[0].config) : DEFAULT_AVATAR;
  }

  /** Untrusted input is sanitized (clamped / allowlisted) before storage. */
  @Put()
  async put(@CurrentPlayer() who: AuthenticatedPlayer, @Body() body: unknown): Promise<AvatarConfig> {
    const config = sanitizeAvatarConfig(body);
    await this.db.query(
      `INSERT INTO avatars (player_id, config) VALUES ($1, $2)
       ON CONFLICT (player_id) DO UPDATE SET config = EXCLUDED.config, updated_at = now()`,
      [who.id, JSON.stringify(config)],
    );
    return config;
  }
}
