/**
 * Data model for the play-chip No-Limit Hold'em table.
 *
 * Everything here is plain JSON (no classes, Maps, functions or `undefined`): the API stores the
 * whole `PokerTableState` in a Postgres jsonb column and reloads it between every action. Absent
 * values are always `null`, never missing.
 */
import type { Card } from "./cards.js";
import type { HandCategory } from "./evaluator.js";

export type PokerStreet = "idle" | "preflop" | "flop" | "turn" | "river" | "showdown";
export type PokerActionKind = "fold" | "check" | "call" | "bet" | "raise" | "all-in";

/** `to` is the player's TOTAL commitment for the current street after the action. */
export type PokerAction =
  | { kind: "fold" }
  | { kind: "check" }
  | { kind: "call" }
  | { kind: "bet"; to: number }
  | { kind: "raise"; to: number }
  | { kind: "all-in" };

export interface PokerTableConfig {
  /** 2..9 */
  maxSeats: number;
  smallBlind: number;
  bigBlind: number;
  minBuyIn: number;
  maxBuyIn: number;
  actionTimeoutMs: number;
}

export interface PokerSeat {
  playerId: string;
  name: string;
  isBot: boolean;
  /** Chips behind (not yet committed). Integer. */
  stack: number;
  /** Will not be dealt into the next hand (does not affect a hand already in progress). */
  sittingOut: boolean;
  /** Stood up during a hand: already folded (unless all-in); removed and cashed out at hand end. */
  leaving: boolean;
  /** Dealt into the current (or most recent) hand. */
  inHand: boolean;
  folded: boolean;
  allIn: boolean;
  /** Chips committed on the current street (the "bet in front"). */
  committedStreet: number;
  /** Chips committed during the whole hand, including `committedStreet`. */
  committedTotal: number;
  /** Has voluntarily acted on this street (posting a blind is not acting). */
  hasActed: boolean;
  /** Table `currentBet` right after this seat's last action this street (used for raise re-opening). */
  actedAtBet: number;
  /** Two cards while in a hand; kept after the hand so a showdown stays visible; [] when none. */
  holeCards: Card[];
  /** Hole cards are public (all-in run-out or showdown). */
  revealed: boolean;
  lastAction: PokerActionKind | null;
}

export interface PokerPot {
  amount: number;
  /** Seat indices that can win this pot (live players who contributed up to this pot's level). */
  eligibleSeats: number[];
}

export interface PokerCashOut {
  playerId: string;
  name: string;
  seatIndex: number;
  /** Final stack leaving the table with the player. */
  amount: number;
  handNumber: number;
}

// --- Events ---------------------------------------------------------------------------------------

export type PokerEventBody =
  | {
      type: "hand-start";
      handNumber: number;
      buttonSeat: number;
      smallBlindSeat: number;
      bigBlindSeat: number;
      /** Seats dealt into the hand, clockwise from the small blind. */
      seats: number[];
    }
  | { type: "post-blind"; seat: number; blind: "small" | "big"; amount: number; allIn: boolean }
  /** Card values are never part of this event; each client reads its own cards from the view. */
  | { type: "deal-hole"; seats: number[]; cardsPerSeat: number }
  | {
      type: "action";
      seat: number;
      kind: PokerActionKind;
      /** Chips added by this action. */
      amount: number;
      /** Seat's street total after the action. */
      toAmount: number;
      allIn: boolean;
      /** Set when the engine acted on the player's behalf. */
      auto: "timeout" | "leaving" | null;
    }
  /** Unmatched part of the biggest bet returned at the end of a street. */
  | { type: "uncalled-return"; seat: number; amount: number }
  | { type: "street"; name: "flop" | "turn" | "river"; cards: Card[]; board: Card[]; pots: PokerPot[] }
  /** Hole cards turned face-up before an all-in run-out. */
  | { type: "reveal"; seat: number; cards: Card[] }
  | { type: "showdown"; seat: number; cards: Card[]; bestCards: Card[]; category: HandCategory; handDescription: string }
  | {
      type: "pot-award";
      potIndex: number;
      amount: number;
      seats: number[];
      /** Parallel to `seats`. */
      amounts: number[];
      /** Winning hand description, or null when the pot was won uncontested. */
      handDescription: string | null;
    }
  | { type: "hand-end"; handNumber: number; /** Stack per seat index (null = empty seat). */ stacks: (number | null)[] };

/** `seq` increases by one per event over the table's whole lifetime (survives hand boundaries). */
export type PokerEvent = PokerEventBody & { seq: number };
export type PokerEventType = PokerEventBody["type"];

// --- Table state ----------------------------------------------------------------------------------

export interface PokerTableState {
  version: 1;
  config: PokerTableConfig;
  /** Length `config.maxSeats`; null = empty seat. */
  seats: (PokerSeat | null)[];
  /**
   * `preflop`..`river` while a hand is running. After a hand: `showdown` if it ended at showdown
   * (board and revealed cards stay visible), otherwise `idle`. Both mean "no hand in progress".
   */
  street: PokerStreet;
  handNumber: number;
  buttonSeat: number | null;
  smallBlindSeat: number | null;
  bigBlindSeat: number | null;
  board: Card[];
  /** Undealt cards. Never sent to clients. */
  deck: Card[];
  /** Chips collected from completed streets (current-street bets live in `seat.committedStreet`). */
  pots: PokerPot[];
  /** Amount a player must reach this street to stay in (preflop: at least the big blind). */
  currentBet: number;
  /** Minimum raise increment (size of the last full bet/raise, at least the big blind). */
  minRaise: number;
  toAct: number | null;
  /** Epoch ms when `toAct` times out, or null. */
  actionDeadline: number | null;
  /** `seq` of the next event. */
  nextSeq: number;
  /** Events of the current / most recent hand (cleared by `startHand`). */
  events: PokerEvent[];
  /** Players removed from the table whose chips must be credited by the caller (drain with `takeCashOuts`). */
  cashOuts: PokerCashOut[];
}

export interface PokerLegalActions {
  canFold: boolean;
  canCheck: boolean;
  canCall: boolean;
  /** Chips needed to call (already capped at the stack; a short call is an all-in). */
  callAmount: number;
  /** Street total after calling. */
  callTo: number;
  canBet: boolean;
  canRaise: boolean;
  /** Pushing the whole stack is legal (as a call, bet or raise). */
  canAllIn: boolean;
  /** Smallest legal street total for a bet/raise (smaller only as all-in, which equals `maxTo`). 0 if none. */
  minTo: number;
  /** Street total when all-in. 0 if no bet/raise is possible. */
  maxTo: number;
}

export type PokerErrorCode =
  | "INVALID_CONFIG"
  | "INVALID_SEAT"
  | "SEAT_TAKEN"
  | "SEAT_EMPTY"
  | "ALREADY_SEATED"
  | "INVALID_BUY_IN"
  | "INVALID_AMOUNT"
  | "HAND_IN_PROGRESS"
  | "NO_HAND_IN_PROGRESS"
  | "NOT_ENOUGH_PLAYERS"
  | "NOT_YOUR_TURN"
  | "ILLEGAL_ACTION";

export class PokerRuleError extends Error {
  constructor(public readonly code: PokerErrorCode, message: string) {
    super(message);
    this.name = "PokerRuleError";
  }
}
