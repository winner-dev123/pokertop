/**
 * Practice-table bot. Preflop: Chen-formula hand strength with position-dependent thresholds.
 * Postflop: Monte-Carlo equity against the live opponents compared with pot odds.
 * Every decision is finally passed through `legalActions`, so the bot can never act illegally.
 */
import { type Card, cardCode } from "./cards.js";
import { rankCardCodes } from "./evaluator.js";
import { legalActions, potTotal } from "./table.js";
import { type PokerAction, type PokerLegalActions, type PokerTableState, PokerRuleError } from "./types.js";

export interface BotPersonality {
  /** 0 = plays many hands (loose) .. 1 = plays few hands (tight). */
  tightness: number;
  /** 0 = passive (calls) .. 1 = aggressive (bets/raises/bluffs). */
  aggression: number;
}

export const DEFAULT_BOT_PERSONALITY: BotPersonality = { tightness: 0.5, aggression: 0.5 };

const DEFAULT_TRIALS = 400;

/**
 * Chen formula preflop score (-1 .. 20). Pairs: AA 20, 22 5. AKs 12, AKo 10, 72o -1.
 */
export function chenScore(a: Card, b: Card): number {
  const ra = cardCode(a) >> 2;
  const rb = cardCode(b) >> 2;
  const hi = Math.max(ra, rb);
  const lo = Math.min(ra, rb);
  const base = (r: number) => (r === 12 ? 10 : r === 11 ? 8 : r === 10 ? 7 : r === 9 ? 6 : (r + 2) / 2);
  if (hi === lo) return Math.max(5, base(hi) * 2);
  let score = base(hi);
  if (a[1] === b[1]) score += 2;
  const gap = hi - lo - 1;
  score -= gap === 0 ? 0 : gap === 1 ? 1 : gap === 2 ? 2 : gap === 3 ? 4 : 5;
  if (gap <= 1 && hi < 10) score += 1; // connected/one-gap below a queen can make straights both ways
  return Math.ceil(score);
}

/**
 * Monte-Carlo equity (0..1, ties shared) of `hole` against `opponents` random hands, completing the
 * board at random. Allocates only a few small typed arrays per call.
 */
export function estimateEquity(hole: readonly Card[], board: readonly Card[], opponents: number, trials: number, rng: () => number): number {
  if (opponents <= 0) return 1;
  const known = new Set<number>([...hole, ...board].map(cardCode));
  const deck = new Int8Array(52 - known.size);
  let n = 0;
  for (let c = 0; c < 52; c++) if (!known.has(c)) deck[n++] = c;
  const boardNeeded = 5 - board.length;
  const draw = boardNeeded + opponents * 2;
  if (draw > deck.length) throw new RangeError("Too many opponents for the remaining deck");

  const hand = new Int8Array(7);
  const fullBoard = new Int8Array(5);
  board.forEach((c, i) => (fullBoard[i] = cardCode(c)));
  const h0 = cardCode(hole[0]!);
  const h1 = cardCode(hole[1]!);
  let score = 0;
  for (let t = 0; t < trials; t++) {
    // Partial Fisher–Yates: the first `draw` slots become a uniform random sample.
    for (let i = 0; i < draw; i++) {
      const j = i + Math.min(deck.length - i - 1, Math.floor(rng() * (deck.length - i)));
      const tmp = deck[i]!;
      deck[i] = deck[j]!;
      deck[j] = tmp;
    }
    for (let k = 0; k < boardNeeded; k++) fullBoard[board.length + k] = deck[k]!;
    for (let k = 0; k < 5; k++) hand[2 + k] = fullBoard[k]!;
    hand[0] = h0;
    hand[1] = h1;
    const mine = rankCardCodes(hand, 7);
    let best = 0;
    let ties = 0;
    for (let o = 0; o < opponents; o++) {
      hand[0] = deck[boardNeeded + o * 2]!;
      hand[1] = deck[boardNeeded + o * 2 + 1]!;
      const theirs = rankCardCodes(hand, 7);
      if (theirs > best) {
        best = theirs;
        ties = 0;
      }
      if (theirs === best) ties++;
    }
    if (mine > best) score += 1;
    else if (mine === best) score += 1 / (ties + 1);
  }
  return score / trials;
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, Number.isFinite(v) ? v : 0.5));

/** Make sure the chosen action is legal; otherwise fall back to check > call > fold. */
function sanitize(action: PokerAction, legal: PokerLegalActions): PokerAction {
  const ok =
    (action.kind === "fold" && legal.canFold) ||
    (action.kind === "check" && legal.canCheck) ||
    (action.kind === "call" && legal.canCall) ||
    (action.kind === "all-in" && legal.canAllIn) ||
    (action.kind === "bet" && legal.canBet && action.to >= legal.minTo && action.to <= legal.maxTo && Number.isInteger(action.to)) ||
    (action.kind === "raise" && legal.canRaise && action.to >= legal.minTo && action.to <= legal.maxTo && Number.isInteger(action.to));
  if (ok) return action;
  if (legal.canCheck) return { kind: "check" };
  if (legal.canCall) return { kind: "call" };
  return { kind: "fold" };
}

/**
 * Choose an action for `seat` (must be the seat to act). `rng` is uniform [0,1).
 * Randomization: small noise on hand strength / equity plus occasional bluffs and size variation.
 */
export function decideBotAction(
  state: PokerTableState,
  seatIndex: number,
  rng: () => number,
  personality: BotPersonality = DEFAULT_BOT_PERSONALITY,
): PokerAction {
  const legal = legalActions(state, seatIndex);
  if (!legal.canFold) throw new PokerRuleError("NOT_YOUR_TURN", `It is not seat ${seatIndex}'s turn`);
  const seat = state.seats[seatIndex]!;
  const tight = clamp01(personality.tightness);
  const aggr = clamp01(personality.aggression);
  const bb = state.config.bigBlind;
  const pot = potTotal(state);
  const toCall = legal.callAmount;

  /** Bet/raise to `target` (street total), clamped; shoves when the remainder would be small. */
  const sizeTo = (target: number): PokerAction => {
    if (!legal.canBet && !legal.canRaise) return legal.canCheck ? { kind: "check" } : { kind: "call" };
    let to = Math.round(Math.max(legal.minTo, Math.min(legal.maxTo, target)));
    if (to >= legal.maxTo * 0.65 || legal.maxTo - to < bb * 2) to = legal.maxTo;
    if (to === legal.maxTo) return { kind: "all-in" };
    return legal.canBet ? { kind: "bet", to } : { kind: "raise", to };
  };
  const passive = (): PokerAction => (legal.canCheck ? { kind: "check" } : { kind: "fold" });

  const opponents = state.seats.filter((s, i) => i !== seatIndex && s?.inHand && !s.folded).length;
  let action: PokerAction;

  if (state.street === "preflop") {
    const score = chenScore(seat.holeCards[0]!, seat.holeCards[1]!) + (rng() - 0.5) * 1.5;
    const tightAdj = (tight - 0.5) * 3;
    // Live players still to act after us this round (0 for the big blind) — fewer = later position.
    let behind = 0;
    for (let k = 1; k < state.seats.length; k++) {
      const i = (seatIndex + k) % state.seats.length;
      if (state.seats[i]?.inHand && !state.seats[i]!.folded) behind++;
      if (i === state.bigBlindSeat) break;
    }
    if (seatIndex === state.bigBlindSeat) behind = 0;
    const openAt = Math.min(10.5, Math.max(4, 5.5 + behind * 0.65 + tightAdj));
    const stackBb = (seat.stack + seat.committedStreet) / bb;
    const raised = state.currentBet > bb;

    if (!raised) {
      const limpers = state.seats.filter((s) => s?.inHand && !s.folded && s.committedStreet >= bb).length - 1;
      if (score >= openAt && (legal.canRaise || legal.canBet)) {
        action = stackBb <= 12 ? { kind: "all-in" } : sizeTo(bb * (2.5 + rng() * 0.5 + Math.max(0, limpers)));
      } else if (legal.canCheck) {
        action = { kind: "check" };
      } else if (score >= openAt - 1.5 - (toCall <= bb / 2 ? 1 : 0) && toCall <= bb && rng() > aggr * 0.5) {
        action = { kind: "call" }; // limp / complete the small blind
      } else {
        action = passive();
      }
    } else {
      const priceBb = state.currentBet / bb;
      let callAt = 7.5 + tightAdj + Math.max(0, Math.log2(priceBb / 3)) * 1.5;
      if (toCall > seat.stack * 0.35) callAt += 1.5; // committing a big part of the stack
      if (toCall <= bb) callAt -= 1;
      const reraiseAt = 11 - aggr * 2 + tightAdj;
      if (score >= reraiseAt && legal.canRaise) action = sizeTo(state.currentBet * (2.8 + rng() * 0.6));
      else if (score >= callAt) action = legal.canCall ? { kind: "call" } : passive();
      else action = passive();
    }
  } else {
    const equity = estimateEquity(seat.holeCards, state.board, opponents, DEFAULT_TRIALS, rng) + (rng() - 0.5) * 0.06;
    // Equity relative to a fair share: 1.0 = average hand against this many opponents.
    const relative = equity * (opponents + 1);
    if (toCall === 0) {
      if (legal.canBet && relative > 1.25 - aggr * 0.15) action = sizeTo(pot * (0.5 + rng() * 0.25));
      else if (legal.canBet && opponents <= 2 && rng() < aggr * 0.12) action = sizeTo(pot * 0.5); // occasional bluff
      else action = { kind: "check" };
    } else {
      const potOdds = toCall / (pot + toCall);
      if (legal.canRaise && relative > 1.6 - aggr * 0.2 && rng() < 0.6 + aggr * 0.3) {
        action = sizeTo(state.currentBet + (pot + toCall) * (0.6 + rng() * 0.3));
      } else if (equity >= potOdds + 0.03 + (tight - 0.5) * 0.1) {
        action = { kind: "call" };
      } else {
        action = passive();
      }
    }
  }
  return sanitize(action, legal);
}
