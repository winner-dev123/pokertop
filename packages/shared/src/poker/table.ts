/**
 * Pure No-Limit Hold'em table engine (play chips only).
 *
 * Immutability contract: every exported function that "changes" the table deep-copies its input
 * (`structuredClone`) and returns a NEW state; inputs are never mutated, so callers may treat them
 * as immutable. Internal helpers (`*Mut`) mutate the working copy in place.
 *
 * Rule simplifications (documented for reviewers):
 * - Simplified dead-button rule: the button moves to the next seat dealt into the new hand; blinds
 *   are the next one/two dealt-in seats after it (heads-up: button = small blind). Players joining
 *   or leaving can therefore occasionally skip or repeat a blind.
 * - A short all-in big blind does not lower the price: others must still call the full big blind.
 * - An all-in bet smaller than the big blind leaves the minimum raise increment at one big blind.
 * - At showdown every live hand is shown (no mucking); clients may hide losers if they wish.
 * - No burn cards (cosmetic only with a uniformly shuffled deck).
 */
import { type Card, shuffleDeck } from "./cards.js";
import { evaluateHand } from "./evaluator.js";
import {
  type PokerAction,
  type PokerActionKind,
  type PokerEventBody,
  type PokerLegalActions,
  type PokerPot,
  type PokerSeat,
  type PokerTableConfig,
  type PokerTableState,
  PokerRuleError,
} from "./types.js";

const clone = <T>(value: T): T => structuredClone(value);

function isInt(n: unknown, min = 0): n is number {
  return typeof n === "number" && Number.isSafeInteger(n) && n >= min;
}

// --- Table setup ------------------------------------------------------------------------------------

export function validateTableConfig(config: PokerTableConfig): void {
  const fail = (msg: string): never => {
    throw new PokerRuleError("INVALID_CONFIG", msg);
  };
  if (!isInt(config.maxSeats, 2) || config.maxSeats > 9) fail("maxSeats must be an integer 2..9");
  if (!isInt(config.smallBlind, 1) || !isInt(config.bigBlind, 1)) fail("blinds must be positive integers");
  if (config.smallBlind > config.bigBlind) fail("smallBlind must not exceed bigBlind");
  if (!isInt(config.minBuyIn, 1) || !isInt(config.maxBuyIn, 1)) fail("buy-ins must be positive integers");
  if (config.minBuyIn < config.bigBlind) fail("minBuyIn must be at least one big blind");
  if (config.minBuyIn > config.maxBuyIn) fail("minBuyIn must not exceed maxBuyIn");
  if (!isInt(config.actionTimeoutMs, 1)) fail("actionTimeoutMs must be a positive integer");
}

export function createTable(config: PokerTableConfig): PokerTableState {
  validateTableConfig(config);
  return {
    version: 1,
    config: { ...config },
    seats: Array.from({ length: config.maxSeats }, () => null),
    street: "idle",
    handNumber: 0,
    buttonSeat: null,
    smallBlindSeat: null,
    bigBlindSeat: null,
    board: [],
    deck: [],
    pots: [],
    currentBet: 0,
    minRaise: config.bigBlind,
    toAct: null,
    actionDeadline: null,
    nextSeq: 1,
    events: [],
    cashOuts: [],
  };
}

export function isHandInProgress(state: PokerTableState): boolean {
  return state.street === "preflop" || state.street === "flop" || state.street === "turn" || state.street === "river";
}

function seatOrThrow(state: PokerTableState, seatIndex: number): PokerSeat {
  if (!isInt(seatIndex) || seatIndex >= state.seats.length) throw new PokerRuleError("INVALID_SEAT", `No seat ${seatIndex}`);
  const seat = state.seats[seatIndex];
  if (!seat) throw new PokerRuleError("SEAT_EMPTY", `Seat ${seatIndex} is empty`);
  return seat;
}

export interface SeatPlayerInput {
  playerId: string;
  name: string;
  isBot: boolean;
  buyIn: number;
}

/** Seat a player (allowed mid-hand; they are dealt in from the next hand). */
export function seatPlayer(state: PokerTableState, seatIndex: number, input: SeatPlayerInput): PokerTableState {
  if (!isInt(seatIndex) || seatIndex >= state.seats.length) throw new PokerRuleError("INVALID_SEAT", `No seat ${seatIndex}`);
  if (state.seats[seatIndex]) throw new PokerRuleError("SEAT_TAKEN", `Seat ${seatIndex} is taken`);
  if (!input.playerId) throw new PokerRuleError("INVALID_SEAT", "playerId is required");
  if (state.seats.some((s) => s?.playerId === input.playerId)) {
    throw new PokerRuleError("ALREADY_SEATED", `Player ${input.playerId} is already seated`);
  }
  const { minBuyIn, maxBuyIn } = state.config;
  if (!isInt(input.buyIn) || input.buyIn < minBuyIn || input.buyIn > maxBuyIn) {
    throw new PokerRuleError("INVALID_BUY_IN", `Buy-in must be an integer in [${minBuyIn}, ${maxBuyIn}]`);
  }
  const s = clone(state);
  s.seats[seatIndex] = {
    playerId: input.playerId,
    name: input.name,
    isBot: input.isBot,
    stack: input.buyIn,
    sittingOut: false,
    leaving: false,
    inHand: false,
    folded: false,
    allIn: false,
    committedStreet: 0,
    committedTotal: 0,
    hasActed: false,
    actedAtBet: 0,
    holeCards: [],
    revealed: false,
    lastAction: null,
  };
  return s;
}

/**
 * Stand a player up.
 * - Not involved in a running hand: removed immediately, stack appended to `cashOuts`.
 * - In a running hand: marked `leaving` and folded right away (out of turn if necessary) unless
 *   all-in. Their committed chips stay in the pot; they are removed at hand end and their final
 *   stack (including anything an all-in leaver wins) is appended to `cashOuts`.
 * `now` is needed because folding may pass the turn and start a new action clock.
 */
export function standUp(state: PokerTableState, seatIndex: number, now: number): PokerTableState {
  seatOrThrow(state, seatIndex);
  const s = clone(state);
  const seat = s.seats[seatIndex]!;
  if (!isHandInProgress(s) || !seat.inHand) {
    removeSeatMut(s, seatIndex);
    return s;
  }
  seat.leaving = true;
  if (seat.folded || seat.allIn) return s;
  seat.folded = true;
  seat.hasActed = true;
  seat.lastAction = "fold";
  pushEvent(s, { type: "action", seat: seatIndex, kind: "fold", amount: 0, toAmount: seat.committedStreet, allIn: false, auto: "leaving" });
  if (s.toAct === null) return s; // cannot happen mid-hand, but keep the engine total
  // Re-evaluate from the seat currently on the clock (it may be this seat, or may no longer need to act).
  advanceMut(s, prevIndex(s, s.toAct), now);
  return s;
}

export function setSittingOut(state: PokerTableState, seatIndex: number, sittingOut: boolean): PokerTableState {
  seatOrThrow(state, seatIndex);
  const s = clone(state);
  s.seats[seatIndex]!.sittingOut = sittingOut;
  return s;
}

/** Add chips between hands (also used to rebuy after busting). The new stack must be within the buy-in range. */
export function topUp(state: PokerTableState, seatIndex: number, amount: number): PokerTableState {
  const seat = seatOrThrow(state, seatIndex);
  if (isHandInProgress(state) && seat.inHand) throw new PokerRuleError("HAND_IN_PROGRESS", "Top up between hands");
  if (seat.leaving) throw new PokerRuleError("ILLEGAL_ACTION", "Player is leaving");
  if (!isInt(amount, 1)) throw new PokerRuleError("INVALID_AMOUNT", "Amount must be a positive integer");
  const next = seat.stack + amount;
  const { minBuyIn, maxBuyIn } = state.config;
  if (next < minBuyIn || next > maxBuyIn) {
    throw new PokerRuleError("INVALID_BUY_IN", `Stack after top-up must be within [${minBuyIn}, ${maxBuyIn}]`);
  }
  const s = clone(state);
  s.seats[seatIndex]!.stack = next;
  return s;
}

/** Drain pending cash-outs: returns the state with an empty `cashOuts` list plus the drained entries. */
export function takeCashOuts(state: PokerTableState): { state: PokerTableState; cashOuts: PokerTableState["cashOuts"] } {
  if (state.cashOuts.length === 0) return { state, cashOuts: [] };
  const s = clone(state);
  const cashOuts = s.cashOuts;
  s.cashOuts = [];
  return { state: s, cashOuts };
}

function removeSeatMut(s: PokerTableState, seatIndex: number): void {
  const seat = s.seats[seatIndex]!;
  s.cashOuts.push({ playerId: seat.playerId, name: seat.name, seatIndex, amount: seat.stack, handNumber: s.handNumber });
  s.seats[seatIndex] = null;
}

// --- Seat iteration helpers ---------------------------------------------------------------------------

function nextIndex(s: PokerTableState, i: number): number {
  return (i + 1) % s.seats.length;
}
function prevIndex(s: PokerTableState, i: number): number {
  return (i - 1 + s.seats.length) % s.seats.length;
}

/** Seat indices clockwise starting AFTER `from` and ending with `from` itself. */
function clockwiseAfter(s: PokerTableState, from: number): number[] {
  const out: number[] = [];
  for (let k = 1; k <= s.seats.length; k++) out.push((from + k) % s.seats.length);
  return out;
}

function isLive(seat: PokerSeat | null): seat is PokerSeat {
  return !!seat && seat.inHand && !seat.folded;
}
function isActive(seat: PokerSeat | null): seat is PokerSeat {
  return isLive(seat) && !seat.allIn;
}

function liveSeats(s: PokerTableState): number[] {
  const out: number[] = [];
  s.seats.forEach((seat, i) => {
    if (isLive(seat)) out.push(i);
  });
  return out;
}

function otherActiveExists(s: PokerTableState, seatIndex: number): boolean {
  return s.seats.some((seat, i) => i !== seatIndex && isActive(seat));
}

/** Total chips in the middle: collected pots plus current-street bets. */
export function potTotal(state: PokerTableState): number {
  let total = 0;
  for (const p of state.pots) total += p.amount;
  for (const seat of state.seats) if (seat) total += seat.committedStreet;
  return total;
}

function pushEvent(s: PokerTableState, body: PokerEventBody): void {
  s.events.push({ ...body, seq: s.nextSeq++ } as PokerTableState["events"][number]);
}

// --- Betting rules ------------------------------------------------------------------------------------

/**
 * Street total this seat must reach to continue. Normally `currentBet`; but when nobody else can act
 * any more (everyone else folded or all-in) there is nothing to call beyond what the others actually
 * put in, so the target drops to the largest other commitment (e.g. a short all-in big blind).
 */
function callTarget(s: PokerTableState, seatIndex: number): number {
  if (otherActiveExists(s, seatIndex)) return s.currentBet;
  let max = 0;
  s.seats.forEach((seat, i) => {
    if (i !== seatIndex && seat?.inHand) max = Math.max(max, seat.committedStreet);
  });
  return Math.min(max, s.currentBet);
}

function needsAction(s: PokerTableState, seatIndex: number): boolean {
  const seat = s.seats[seatIndex] ?? null;
  if (!isActive(seat)) return false;
  if (seat.committedStreet < callTarget(s, seatIndex)) return true;
  // Matched: still gets an option (e.g. the big blind preflop) if it hasn't acted and someone could respond.
  return !seat.hasActed && otherActiveExists(s, seatIndex);
}

const NO_ACTIONS: PokerLegalActions = {
  canFold: false,
  canCheck: false,
  canCall: false,
  callAmount: 0,
  callTo: 0,
  canBet: false,
  canRaise: false,
  canAllIn: false,
  minTo: 0,
  maxTo: 0,
};

/**
 * Legal actions for `seatIndex` (all false unless it is that seat's turn).
 *
 * Re-opening rule: a player who has already acted this street may only raise again if the bet has
 * since grown by at least one full minimum raise (cumulatively). An all-in that is less than a full
 * raise therefore does NOT re-open the betting to players who already acted: they may only call or
 * fold. Players yet to act may still raise.
 */
export function legalActions(state: PokerTableState, seatIndex: number): PokerLegalActions {
  if (!isHandInProgress(state) || state.toAct !== seatIndex) return { ...NO_ACTIONS };
  const seat = state.seats[seatIndex] ?? null;
  if (!isActive(seat)) return { ...NO_ACTIONS };

  const callTo = callTarget(state, seatIndex);
  const toCall = Math.max(0, callTo - seat.committedStreet);
  const allInTo = seat.committedStreet + seat.stack;
  const res: PokerLegalActions = {
    ...NO_ACTIONS,
    canFold: true,
    canCheck: toCall === 0,
    canCall: toCall > 0,
    callAmount: Math.min(toCall, seat.stack),
    callTo: Math.min(callTo, allInTo),
  };
  // Betting/raising only makes sense with chips beyond the call and someone left to respond.
  if (allInTo > callTo && otherActiveExists(state, seatIndex)) {
    if (state.currentBet === 0) {
      res.canBet = true;
      res.minTo = Math.min(state.config.bigBlind, allInTo);
      res.maxTo = allInTo;
    } else if (!seat.hasActed || state.currentBet - seat.actedAtBet >= state.minRaise) {
      res.canRaise = true;
      res.minTo = Math.min(state.currentBet + state.minRaise, allInTo);
      res.maxTo = allInTo;
    }
  }
  res.canAllIn = res.canBet || res.canRaise || (seat.stack > 0 && allInTo <= callTo);
  return res;
}

/** Apply a player's action. Throws `PokerRuleError` for anything illegal; returns the new state. */
export function applyAction(state: PokerTableState, seatIndex: number, action: PokerAction, now: number): PokerTableState {
  if (!isHandInProgress(state)) throw new PokerRuleError("NO_HAND_IN_PROGRESS", "No hand in progress");
  if (state.toAct !== seatIndex) throw new PokerRuleError("NOT_YOUR_TURN", `It is not seat ${seatIndex}'s turn`);
  const s = clone(state);
  performActionMut(s, seatIndex, action, now, null);
  return s;
}

/** If the clock has run out: auto-check when free, otherwise auto-fold. Returns the input unchanged otherwise. */
export function handleTimeout(state: PokerTableState, now: number): PokerTableState {
  if (!isHandInProgress(state) || state.toAct === null || state.actionDeadline === null || now < state.actionDeadline) return state;
  const s = clone(state);
  const seat = s.toAct!;
  const legal = legalActions(s, seat);
  performActionMut(s, seat, legal.canCheck ? { kind: "check" } : { kind: "fold" }, now, "timeout");
  return s;
}

function performActionMut(
  s: PokerTableState,
  seatIndex: number,
  action: PokerAction,
  now: number,
  auto: "timeout" | "leaving" | null,
): void {
  const legal = legalActions(s, seatIndex);
  const seat = s.seats[seatIndex]!;
  const illegal = (msg: string): never => {
    throw new PokerRuleError("ILLEGAL_ACTION", msg);
  };
  const checkTo = (to: unknown): number => {
    if (!isInt(to) || to < legal.minTo || to > legal.maxTo) {
      throw new PokerRuleError("INVALID_AMOUNT", `Amount must be an integer in [${legal.minTo}, ${legal.maxTo}]`);
    }
    return to;
  };

  let target: number; // street total after the action
  let kind: PokerActionKind = action.kind;
  switch (action.kind) {
    case "fold":
      if (!legal.canFold) illegal("Cannot fold now");
      target = seat.committedStreet;
      break;
    case "check":
      if (!legal.canCheck) illegal("Cannot check facing a bet");
      target = seat.committedStreet;
      break;
    case "call":
      if (!legal.canCall) illegal("Nothing to call");
      target = seat.committedStreet + legal.callAmount;
      break;
    case "bet":
      if (!legal.canBet) illegal("Cannot bet now");
      target = checkTo(action.to);
      break;
    case "raise":
      if (!legal.canRaise) illegal("Cannot raise now");
      target = checkTo(action.to);
      break;
    case "all-in":
      if (!legal.canAllIn) illegal("Cannot go all-in now (only call or fold)");
      target = seat.committedStreet + seat.stack;
      break;
    default:
      throw new PokerRuleError("ILLEGAL_ACTION", `Unknown action ${(action as { kind: unknown }).kind}`);
  }

  const added = target - seat.committedStreet;
  seat.stack -= added;
  seat.committedStreet = target;
  seat.committedTotal += added;
  if (seat.stack === 0 && added > 0) {
    seat.allIn = true;
    kind = kind === "fold" ? kind : "all-in";
  }
  if (action.kind === "fold") seat.folded = true;
  if (target > s.currentBet) {
    // Only a full raise (increment >= minRaise) changes the minimum increment; smaller all-ins don't.
    const increment = target - s.currentBet;
    if (increment >= s.minRaise) s.minRaise = increment;
    s.currentBet = target;
  }
  seat.hasActed = true;
  seat.actedAtBet = s.currentBet;
  seat.lastAction = kind;
  pushEvent(s, { type: "action", seat: seatIndex, kind, amount: added, toAmount: target, allIn: seat.allIn, auto });
  advanceMut(s, seatIndex, now);
}

// --- Hand flow ----------------------------------------------------------------------------------------

/**
 * Start a new hand. Requires no hand in progress and at least two seated players with chips who are
 * not sitting out. `rng` (uniform [0,1)) shuffles the deck and picks the first button.
 */
export function startHand(state: PokerTableState, rng: () => number, now: number): PokerTableState {
  if (isHandInProgress(state)) throw new PokerRuleError("HAND_IN_PROGRESS", "A hand is already in progress");
  const eligible: number[] = [];
  state.seats.forEach((seat, i) => {
    if (seat && !seat.sittingOut && !seat.leaving && seat.stack > 0) eligible.push(i);
  });
  if (eligible.length < 2) throw new PokerRuleError("NOT_ENOUGH_PLAYERS", "Need at least two players with chips");

  const s = clone(state);
  const { smallBlind, bigBlind } = s.config;
  s.seats.forEach((seat, i) => {
    if (!seat) return;
    seat.inHand = eligible.includes(i);
    seat.folded = false;
    seat.allIn = false;
    seat.committedStreet = 0;
    seat.committedTotal = 0;
    seat.hasActed = false;
    seat.actedAtBet = 0;
    seat.holeCards = [];
    seat.revealed = false;
    seat.lastAction = null;
  });
  s.handNumber += 1;
  s.events = [];
  s.board = [];
  s.pots = [];

  const nextEligible = (from: number) => clockwiseAfter(s, from).find((i) => eligible.includes(i))!;
  const button =
    s.buttonSeat === null ? eligible[Math.min(eligible.length - 1, Math.floor(rng() * eligible.length))]! : nextEligible(s.buttonSeat);
  // Heads-up: the button posts the small blind (and therefore acts first preflop, last postflop).
  const sb = eligible.length === 2 ? button : nextEligible(button);
  const bb = nextEligible(sb);
  s.buttonSeat = button;
  s.smallBlindSeat = sb;
  s.bigBlindSeat = bb;
  s.street = "preflop";
  s.currentBet = 0;
  s.minRaise = bigBlind;

  const order = [sb, ...clockwiseAfter(s, sb).filter((i) => i !== sb && eligible.includes(i))];
  pushEvent(s, { type: "hand-start", handNumber: s.handNumber, buttonSeat: button, smallBlindSeat: sb, bigBlindSeat: bb, seats: order });

  const post = (seatIndex: number, blind: "small" | "big", amount: number) => {
    const seat = s.seats[seatIndex]!;
    const paid = Math.min(amount, seat.stack); // a short stack posts what it has and is all-in
    seat.stack -= paid;
    seat.committedStreet = paid;
    seat.committedTotal = paid;
    seat.allIn = seat.stack === 0;
    pushEvent(s, { type: "post-blind", seat: seatIndex, blind, amount: paid, allIn: seat.allIn });
  };
  post(sb, "small", smallBlind);
  post(bb, "big", bigBlind);
  // Others must call the full big blind even if the big blind was posted short.
  s.currentBet = bigBlind;

  const deck = shuffleDeck(rng);
  for (let round = 0; round < 2; round++) {
    for (const i of order) s.seats[i]!.holeCards.push(deck.pop()!);
  }
  s.deck = deck;
  pushEvent(s, { type: "deal-hole", seats: order, cardsPerSeat: 2 });

  s.toAct = null;
  s.actionDeadline = null;
  advanceMut(s, bb, now);
  return s;
}

/** Pass the turn to the next seat (clockwise after `fromSeat`) that must act, or close the street. */
function advanceMut(s: PokerTableState, fromSeat: number, now: number): void {
  if (liveSeats(s).length <= 1) {
    closeStreetMut(s, now);
    return;
  }
  const next = clockwiseAfter(s, fromSeat).find((i) => needsAction(s, i));
  if (next === undefined) {
    closeStreetMut(s, now);
    return;
  }
  if (next !== s.toAct || s.actionDeadline === null) s.actionDeadline = now + s.config.actionTimeoutMs;
  s.toAct = next;
}

/**
 * Build main and side pots from each dealt-in seat's total commitment. Folded players' chips are dead
 * money that counts toward pots they can't win. Levels come from live players' totals; anything a
 * folded player put in above the highest live level is added to the last pot.
 */
export function buildPots(contributions: readonly { seat: number; amount: number; folded: boolean }[]): PokerPot[] {
  const levels = [...new Set(contributions.filter((c) => !c.folded && c.amount > 0).map((c) => c.amount))].sort((a, b) => a - b);
  const pots: PokerPot[] = [];
  let prev = 0;
  for (const level of levels) {
    let amount = 0;
    for (const c of contributions) amount += Math.min(c.amount, level) - Math.min(c.amount, prev);
    const eligibleSeats = contributions.filter((c) => !c.folded && c.amount >= level).map((c) => c.seat).sort((a, b) => a - b);
    pots.push({ amount, eligibleSeats });
    prev = level;
  }
  let leftover = 0;
  for (const c of contributions) leftover += Math.max(0, c.amount - prev);
  if (leftover > 0) {
    const last = pots[pots.length - 1];
    if (last) last.amount += leftover;
    else pots.push({ amount: leftover, eligibleSeats: contributions.filter((c) => !c.folded).map((c) => c.seat) });
  }
  return pots;
}

function potsFromSeats(s: PokerTableState): PokerPot[] {
  const contributions: { seat: number; amount: number; folded: boolean }[] = [];
  s.seats.forEach((seat, i) => {
    if (seat?.inHand) contributions.push({ seat: i, amount: seat.committedTotal, folded: seat.folded });
  });
  return buildPots(contributions);
}

/** End the betting round: return any uncalled bet, collect bets into pots, then deal on / finish. */
function closeStreetMut(s: PokerTableState, now: number): void {
  // Uncalled bet: the part of the single largest street commitment nobody matched goes back.
  const bets = s.seats
    .map((seat, i) => ({ i, amt: seat?.inHand ? seat.committedStreet : 0 }))
    .sort((a, b) => b.amt - a.amt);
  const top = bets[0];
  const second = bets[1]?.amt ?? 0;
  if (top && top.amt > second) {
    const seat = s.seats[top.i]!;
    const refund = top.amt - second;
    seat.stack += refund;
    seat.committedStreet -= refund;
    seat.committedTotal -= refund;
    seat.allIn = seat.stack === 0;
    pushEvent(s, { type: "uncalled-return", seat: top.i, amount: refund });
  }

  s.pots = potsFromSeats(s);
  for (const seat of s.seats) {
    if (!seat?.inHand) continue;
    seat.committedStreet = 0;
    seat.hasActed = false;
    seat.actedAtBet = 0;
    if (!seat.folded && !seat.allIn) seat.lastAction = null;
  }
  s.currentBet = 0;
  s.minRaise = s.config.bigBlind;
  s.toAct = null;
  s.actionDeadline = null;

  const live = liveSeats(s);
  if (live.length === 1) {
    awardUncontestedMut(s, live[0]!);
    return;
  }
  const active = live.filter((i) => !s.seats[i]!.allIn);
  if (s.street === "river") {
    showdownMut(s);
    return;
  }
  if (active.length <= 1) {
    // Nobody can bet any more: table the hands and run the board out.
    for (const i of live) {
      const seat = s.seats[i]!;
      if (!seat.revealed) {
        seat.revealed = true;
        pushEvent(s, { type: "reveal", seat: i, cards: [...seat.holeCards] });
      }
    }
    while (s.board.length < 5) dealNextStreetMut(s);
    showdownMut(s);
    return;
  }
  dealNextStreetMut(s);
  advanceMut(s, s.buttonSeat!, now);
}

function dealNextStreetMut(s: PokerTableState): void {
  const name = s.street === "preflop" ? "flop" : s.street === "flop" ? "turn" : "river";
  const count = name === "flop" ? 3 : 1;
  const cards: Card[] = [];
  for (let k = 0; k < count; k++) cards.push(s.deck.pop()!);
  s.board.push(...cards);
  s.street = name;
  pushEvent(s, { type: "street", name, cards, board: [...s.board], pots: clone(s.pots) });
}

/** Seats ordered clockwise starting left of the button (used for showing order and odd chips). */
function fromButton(s: PokerTableState, seats: readonly number[]): number[] {
  return clockwiseAfter(s, s.buttonSeat ?? 0).filter((i) => seats.includes(i));
}

function awardUncontestedMut(s: PokerTableState, winner: number): void {
  s.pots.forEach((pot, potIndex) => {
    s.seats[winner]!.stack += pot.amount;
    pushEvent(s, { type: "pot-award", potIndex, amount: pot.amount, seats: [winner], amounts: [pot.amount], handDescription: null });
  });
  s.pots = [];
  endHandMut(s, "idle");
}

function showdownMut(s: PokerTableState): void {
  s.street = "showdown";
  const live = fromButton(s, liveSeats(s));
  const evals = new Map<number, ReturnType<typeof evaluateHand>>();
  for (const i of live) {
    const seat = s.seats[i]!;
    const ev = evaluateHand([...seat.holeCards, ...s.board]);
    evals.set(i, ev);
    seat.revealed = true;
    pushEvent(s, {
      type: "showdown",
      seat: i,
      cards: [...seat.holeCards],
      bestCards: ev.cards,
      category: ev.category,
      handDescription: ev.description,
    });
  }
  s.pots.forEach((pot, potIndex) => {
    const contenders = pot.eligibleSeats.filter((i) => evals.has(i));
    let best = -1;
    for (const i of contenders) best = Math.max(best, evals.get(i)!.rank);
    // Winners clockwise from the button: the first one(s) get any odd chips.
    const winners = fromButton(s, contenders.filter((i) => evals.get(i)!.rank === best));
    const share = Math.floor(pot.amount / winners.length);
    let odd = pot.amount - share * winners.length;
    const amounts = winners.map(() => share + (odd-- > 0 ? 1 : 0));
    winners.forEach((w, k) => (s.seats[w]!.stack += amounts[k]!));
    pushEvent(s, {
      type: "pot-award",
      potIndex,
      amount: pot.amount,
      seats: winners,
      amounts,
      handDescription: evals.get(winners[0]!)!.description,
    });
  });
  s.pots = [];
  endHandMut(s, "showdown");
}

function endHandMut(s: PokerTableState, finalStreet: "idle" | "showdown"): void {
  for (const seat of s.seats) {
    if (!seat) continue;
    seat.committedStreet = 0;
    seat.committedTotal = 0;
    seat.hasActed = false;
    seat.actedAtBet = 0;
  }
  s.street = finalStreet;
  s.toAct = null;
  s.actionDeadline = null;
  s.currentBet = 0;
  s.minRaise = s.config.bigBlind;
  s.deck = [];
  pushEvent(s, { type: "hand-end", handNumber: s.handNumber, stacks: s.seats.map((seat) => (seat ? seat.stack : null)) });
  s.seats.forEach((seat, i) => {
    if (seat?.leaving) removeSeatMut(s, i);
  });
}
