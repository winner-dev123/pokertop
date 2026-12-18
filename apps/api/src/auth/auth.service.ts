import { Inject, Injectable, UnauthorizedException } from "@nestjs/common";
import { jwtVerify, SignJWT } from "jose";
import { isUuid } from "../common/crypto.js";
import { APP_CONFIG, type AppConfig } from "../config/config.js";
import { Database } from "../db/database.js";

export interface AuthenticatedPlayer {
  id: string;
  nickname: string;
}

const ISSUER = "pokertop";
const AUDIENCE = "pokertop-client";
/** Statuses that end every session. Self-excluded players can still sign in (balance, withdrawals). */
const LOCKED_OUT = new Set(["suspended", "closed"]);

@Injectable()
export class AuthService {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly db: Database,
  ) {}

  async issue(player: AuthenticatedPlayer, ttl = "12h"): Promise<string> {
    const r = await this.db.query<{ session_epoch: number }>("SELECT session_epoch FROM players WHERE id = $1", [player.id]);
    return new SignJWT({ nick: player.nickname, ep: r.rows[0]?.session_epoch ?? 0 })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject(player.id)
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setIssuedAt()
      .setExpirationTime(ttl)
      .sign(this.config.auth.jwtSecret);
  }

  /**
   * Signature + expiry, then one PK lookup so that a password reset (epoch bump) or
   * a suspension takes effect immediately instead of when the 12 h token expires.
   */
  async verify(token: string): Promise<AuthenticatedPlayer> {
    let id: string, nickname: string, epoch: number;
    try {
      const { payload } = await jwtVerify(token, this.config.auth.jwtSecret, {
        issuer: ISSUER, audience: AUDIENCE, algorithms: ["HS256"],
      });
      if (!isUuid(payload.sub) || typeof payload.nick !== "string") throw new Error("claims");
      id = payload.sub;
      nickname = payload.nick;
      epoch = typeof payload.ep === "number" ? payload.ep : 0;
    } catch {
      throw new UnauthorizedException("Invalid or expired session");
    }
    const r = await this.db.query<{ session_epoch: number; status: string }>(
      "SELECT session_epoch, status FROM players WHERE id = $1", [id],
    );
    const row = r.rows[0];
    if (!row || row.session_epoch !== epoch || LOCKED_OUT.has(row.status)) {
      throw new UnauthorizedException("Your session has ended. Please sign in again.");
    }
    return { id, nickname };
  }
}
