/**
 * Client-safe projection of the table. Never contains the deck or another player's hole cards
 * (unless they were turned face-up for an all-in run-out or showdown).
 */
import type { Card } from "./cards.js";
import { isHandInProgress, legalActions, potTotal } from "./table.js";
import type {
  PokerActionKind,
  PokerEvent,
  PokerLegalActions,
  PokerPot,
  PokerStreet,
  PokerTableConfig,
  PokerTableState,
} from "./types.js";

export interface PokerSeatView {
  seatIndex: number;
  playerId: string;
  name: string;
  isBot: boolean;
  stack: number;
  sittingOut: boolean;
  leaving: boolean;
  inHand: boolean;
  folded: boolean;
  allIn: boolean;
  committedStreet: number;
  committedTotal: number;
  lastAction: PokerActionKind | null;
  /** The seat holds cards (render card backs when `holeCards` is null). */
  hasCards: boolean;
  /** Visible only to the owner, or to everyone once revealed. */
  holeCards: Card[] | null;
  revealed: boolean;
}

export interface PokerTableView {
  config: PokerTableConfig;
  viewerSeat: number | null;
  seats: (PokerSeatView | null)[];
  street: PokerStreet;
  handInProgress: boolean;
  handNumber: number;
  buttonSeat: number | null;
  smallBlindSeat: number | null;
  bigBlindSeat: number | null;
  board: Card[];
  pots: PokerPot[];
  /** Pots plus current-street bets. */
  potTotal: number;
  currentBet: number;
  minRaise: number;
  toAct: number | null;
  actionDeadline: number | null;
  /** Current-hand events (contain no hidden card values). */
  events: PokerEvent[];
  /** Present only when it is the viewer's turn. */
  legalActions: PokerLegalActions | null;
}

export function publicView(state: PokerTableState, viewerSeat: number | null): PokerTableView {
  const seats = state.seats.map((seat, i): PokerSeatView | null => {
    if (!seat) return null;
    const hasCards = seat.holeCards.length > 0;
    const visible = hasCards && (seat.revealed || i === viewerSeat);
    return {
      seatIndex: i,
      playerId: seat.playerId,
      name: seat.name,
      isBot: seat.isBot,
      stack: seat.stack,
      sittingOut: seat.sittingOut,
      leaving: seat.leaving,
      inHand: seat.inHand,
      folded: seat.folded,
      allIn: seat.allIn,
      committedStreet: seat.committedStreet,
      committedTotal: seat.committedTotal,
      lastAction: seat.lastAction,
      hasCards,
      holeCards: visible ? [...seat.holeCards] : null,
      revealed: seat.revealed,
    };
  });
  const myTurn = viewerSeat !== null && state.toAct === viewerSeat && isHandInProgress(state);
  return {
    config: { ...state.config },
    viewerSeat,
    seats,
    street: state.street,
    handInProgress: isHandInProgress(state),
    handNumber: state.handNumber,
    buttonSeat: state.buttonSeat,
    smallBlindSeat: state.smallBlindSeat,
    bigBlindSeat: state.bigBlindSeat,
    board: [...state.board],
    pots: structuredClone(state.pots),
    potTotal: potTotal(state),
    currentBet: state.currentBet,
    minRaise: state.minRaise,
    toAct: state.toAct,
    actionDeadline: state.actionDeadline,
    // Events never carry hidden cards (deal-hole has no values; reveal/showdown are public by definition).
    events: structuredClone(state.events),
    legalActions: myTurn ? legalActions(state, viewerSeat) : null,
  };
}
