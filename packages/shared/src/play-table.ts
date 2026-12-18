/**
 * HTTP contract for the play-chip Hold'em tables. Play chips are free, have no cash value and are
 * kept in their own balance — they never touch the real-money wallet or its ledger.
 */
import type { AvatarConfig } from "./avatar.js";
import type { PokerTableView } from "./poker/view.js";

export interface PlayTableStakes {
  smallBlind: number;
  bigBlind: number;
  minBuyIn: number;
  maxBuyIn: number;
}

export interface PlayTableResponse {
  roomId: string;
  /** Monotonic; bumps on every state change. */
  version: number;
  /** Server clock (epoch ms) when the view was produced, for deadline countdowns. */
  serverTime: number;
  stakes: PlayTableStakes;
  view: PokerTableView;
  /** Saved avatar of each seated human, by playerId. Bots are absent (clients pick a catalog model). */
  avatars: Record<string, AvatarConfig>;
  /** Viewer's play-chip balance off the table; null for anonymous viewers. */
  playChips: number | null;
}

export interface PlayChipBalance {
  balance: number;
  /** When the next free refill becomes available (ISO), or null if not below the refill level. */
  nextRefillAt: string | null;
}

export type PlayTableActionRequest =
  | { kind: "fold" | "check" | "call" | "all-in" }
  | { kind: "bet" | "raise"; to: number };

/** Bots use ids with this prefix; never a real player id (those are UUIDs). */
export const PLAY_BOT_PREFIX = "bot:";
export const isPlayBot = (playerId: string): boolean => playerId.startsWith(PLAY_BOT_PREFIX);
