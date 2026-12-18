import { Controller, Delete, HttpCode, Inject, Injectable, Post, UseGuards } from "@nestjs/common";
import { APP_CONFIG, type AppConfig } from "../config/config.js";
import { randomToken, sha256Hex } from "../common/crypto.js";
import { AuthGuard, CurrentPlayer } from "../auth/auth.guard.js";
import type { AuthenticatedPlayer } from "../auth/auth.service.js";
import { Database } from "../db/database.js";
import { RealtimeBus } from "../realtime/realtime.bus.js";

export const PAIRING_TTL_MS = 120_000;

export interface DeviceHandle {
  revoke(reason: string): void;
}

/**
 * Mobile camera pairing. Tokens are single-use, short-lived, and stored only as SHA-256 hashes in
 * Postgres (any API instance can consume a code another instance issued). Paired devices are
 * publish-only and revocable; revocation reaches devices on other instances through the bus.
 */
@Injectable()
export class PairingService {
  private readonly devices = new Map<string, Set<DeviceHandle>>();

  /** Clock, overridable in tests. */
  now: () => number = Date.now;

  constructor(
    private readonly db: Database,
    private readonly bus: RealtimeBus,
  ) {
    this.bus.subscribe((m) => {
      if (m.t === "rv" && m.i !== this.bus.instanceId) this.revokeLocal(m.p);
    });
  }

  async create(player: AuthenticatedPlayer): Promise<{ pairingToken: string; expiresAt: number }> {
    const pairingToken = randomToken(32);
    const expiresAt = this.now() + PAIRING_TTL_MS;
    await this.db.tx(async (c) => {
      // One outstanding code per player: a new QR invalidates older ones. Also sweep expired codes.
      await c.query("DELETE FROM pairing_tokens WHERE player_id = $1 OR expires_at < now()", [player.id]);
      await c.query("INSERT INTO pairing_tokens (token_hash, player_id, expires_at) VALUES ($1, $2, $3)", [
        sha256Hex(pairingToken), player.id, new Date(expiresAt),
      ]);
    });
    return { pairingToken, expiresAt };
  }

  /** Atomically consume a token. Returns the bound player, or null if invalid/expired/used. */
  async consume(token: string): Promise<{ playerId: string; nickname: string } | null> {
    if (typeof token !== "string" || token.length < 16 || token.length > 128) return null;
    const { rows } = await this.db.query<{ player_id: string; expires_at: Date; nickname: string }>(
      `WITH used AS (DELETE FROM pairing_tokens WHERE token_hash = $1 RETURNING player_id, expires_at)
       SELECT used.player_id, used.expires_at, p.nickname FROM used JOIN players p ON p.id = used.player_id`,
      [sha256Hex(token)],
    );
    const p = rows[0];
    if (!p || p.expires_at.getTime() < this.now()) return null;
    return { playerId: p.player_id, nickname: p.nickname };
  }

  registerDevice(playerId: string, handle: DeviceHandle): () => void {
    let set = this.devices.get(playerId);
    if (!set) this.devices.set(playerId, (set = new Set()));
    set.add(handle);
    return () => {
      set!.delete(handle);
      if (set!.size === 0) this.devices.delete(playerId);
    };
  }

  /** Revoke outstanding codes and every paired device (on all instances). Returns devices closed here. */
  async revokeAll(playerId: string): Promise<number> {
    await this.db.query("DELETE FROM pairing_tokens WHERE player_id = $1", [playerId]);
    this.bus.publish({ t: "rv", i: this.bus.instanceId, p: playerId });
    return this.revokeLocal(playerId);
  }

  private revokeLocal(playerId: string): number {
    let n = 0;
    for (const d of this.devices.get(playerId) ?? []) {
      d.revoke("revoked by owner");
      n++;
    }
    this.devices.delete(playerId);
    return n;
  }
}

@Controller("pairing")
@UseGuards(AuthGuard)
export class PairingController {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly pairing: PairingService,
  ) {}

  @Post()
  @HttpCode(201)
  async create(@CurrentPlayer() who: AuthenticatedPlayer) {
    const { pairingToken, expiresAt } = await this.pairing.create(who);
    return {
      pairingToken,
      expiresAt: new Date(expiresAt).toISOString(),
      captureUrl: `${this.config.publicWebUrl}/capture/${encodeURIComponent(pairingToken)}`,
    };
  }

  @Delete("devices")
  async revoke(@CurrentPlayer() who: AuthenticatedPlayer) {
    return { revoked: await this.pairing.revokeAll(who.id) };
  }
}
