import { Controller, Delete, HttpCode, Inject, Injectable, type OnModuleDestroy, Post, UseGuards } from "@nestjs/common";
import { APP_CONFIG, type AppConfig } from "../config/config.js";
import { randomToken, sha256Hex } from "../common/crypto.js";
import { AuthGuard, CurrentPlayer } from "../auth/auth.guard.js";
import type { AuthenticatedPlayer } from "../auth/auth.service.js";

export const PAIRING_TTL_MS = 120_000;

interface PendingPairing {
  playerId: string;
  nickname: string;
  expiresAt: number;
}

export interface DeviceHandle {
  revoke(reason: string): void;
}

/**
 * Mobile camera pairing. Tokens are single-use, short-lived, and stored only as
 * SHA-256 hashes. Paired devices are publish-only and revocable.
 *
 * Single-instance in-memory store; move to Redis (SET NX PX / GETDEL) before
 * running more than one API instance.
 */
@Injectable()
export class PairingService implements OnModuleDestroy {
  private readonly pending = new Map<string, PendingPairing>();
  private readonly devices = new Map<string, Set<DeviceHandle>>();
  private readonly sweeper = setInterval(() => this.sweep(), 30_000).unref();

  /** Clock, overridable in tests. */
  now: () => number = Date.now;

  create(player: AuthenticatedPlayer): { pairingToken: string; expiresAt: number } {
    // One outstanding code per player: a new QR invalidates older ones.
    for (const [k, v] of this.pending) if (v.playerId === player.id) this.pending.delete(k);
    const pairingToken = randomToken(32);
    const expiresAt = this.now() + PAIRING_TTL_MS;
    this.pending.set(sha256Hex(pairingToken), { playerId: player.id, nickname: player.nickname, expiresAt });
    return { pairingToken, expiresAt };
  }

  /** Atomically consume a token. Returns the bound player, or null if invalid/expired/used. */
  consume(token: string): { playerId: string; nickname: string } | null {
    if (typeof token !== "string" || token.length < 16 || token.length > 128) return null;
    const key = sha256Hex(token);
    const p = this.pending.get(key);
    this.pending.delete(key);
    if (!p || p.expiresAt < this.now()) return null;
    return { playerId: p.playerId, nickname: p.nickname };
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

  revokeAll(playerId: string): number {
    let n = 0;
    for (const [k, v] of this.pending) if (v.playerId === playerId) this.pending.delete(k);
    for (const d of this.devices.get(playerId) ?? []) {
      d.revoke("revoked by owner");
      n++;
    }
    this.devices.delete(playerId);
    return n;
  }

  private sweep(): void {
    const t = this.now();
    for (const [k, v] of this.pending) if (v.expiresAt < t) this.pending.delete(k);
  }

  onModuleDestroy(): void {
    clearInterval(this.sweeper);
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
  create(@CurrentPlayer() who: AuthenticatedPlayer) {
    const { pairingToken, expiresAt } = this.pairing.create(who);
    return {
      pairingToken,
      expiresAt: new Date(expiresAt).toISOString(),
      captureUrl: `${this.config.publicWebUrl}/capture/${encodeURIComponent(pairingToken)}`,
    };
  }

  @Delete("devices")
  revoke(@CurrentPlayer() who: AuthenticatedPlayer) {
    return { revoked: this.pairing.revokeAll(who.id) };
  }
}
