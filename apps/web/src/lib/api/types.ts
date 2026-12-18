import type { PlayTableStakes } from "@pokertop/shared";
import type { AvatarConfig } from "@pokertop/shared";
import type { Player } from "../stores/session";

export type { Player, AvatarConfig };

export interface GuestLoginResponse {
  token: string;
  player: Player;
}

export interface WalletBalance {
  currency: string;
  /** Integer minor units. */
  balance: number;
}

export interface WalletTransaction {
  id: string;
  type: string;
  amount: number;
  currency: string;
  balanceAfter: number;
  createdAt: string;
}

export interface Room {
  id: string;
  arenaId: string;
  name: string;
  maxSeats: 6 | 9;
  /** Seated at the play-chip table (bots included). */
  players: number;
  humans: number;
  watching: number;
  facialTrackingAllowed: boolean;
  stakes: PlayTableStakes;
}

export interface PairingResponse {
  pairingToken: string;
  /** ISO timestamp or epoch milliseconds. */
  expiresAt: string | number;
  captureUrl: string;
}
