/**
 * Hold'em hand evaluator: best five of 5–7 cards.
 *
 * Ranks are packed integers (higher = better): `category << 20` followed by up to five 4-bit rank
 * nibbles describing the hand (e.g. pair rank, then kickers). The direct bitmask approach avoids
 * enumerating the 21 five-card subsets and allocates nothing in `rankCardCodes`, which is what the
 * bot's Monte-Carlo loop calls.
 */
import { type Card, cardCode, cardFromCode } from "./cards.js";

export const HAND_CATEGORIES = [
  "high-card",
  "pair",
  "two-pair",
  "three-of-a-kind",
  "straight",
  "flush",
  "full-house",
  "four-of-a-kind",
  "straight-flush",
] as const;
export type HandCategory = (typeof HAND_CATEGORIES)[number];

export interface HandEvaluation {
  /** Comparable strength; higher wins, equal means a split. */
  rank: number;
  category: HandCategory;
  /** The five cards that make the hand, in "significance" order (e.g. the pair first, then kickers). */
  cards: Card[];
  /** e.g. "Two Pair, Kings and Sevens", "Flush, Ace high", "Full House, Queens over Fours". */
  description: string;
}

const RANK_NAMES = ["Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Jack", "Queen", "King", "Ace"];
const RANK_PLURALS = ["Twos", "Threes", "Fours", "Fives", "Sixes", "Sevens", "Eights", "Nines", "Tens", "Jacks", "Queens", "Kings", "Aces"];

// --- Lookup tables over 13-bit rank masks -------------------------------------------------------

const POPCOUNT = new Uint8Array(8192);
/** Highest rank index of a straight contained in the mask (wheel = 3, i.e. Five high), or -1. */
const STRAIGHT_TOP = new Int8Array(8192);
for (let m = 0; m < 8192; m++) {
  POPCOUNT[m] = (m & 1) + POPCOUNT[m >> 1]!;
  const ext = (m << 1) | ((m >> 12) & 1); // bit 0 = ace-low, bit r+1 = rank r
  let top = -1;
  for (let hi = 13; hi >= 4; hi--) {
    if (((ext >> (hi - 4)) & 31) === 31) {
      top = hi - 1;
      break;
    }
  }
  STRAIGHT_TOP[m] = top;
}

/** Pack the `n` highest ranks of `mask` into nibbles starting at bit `shift` and moving right. */
function packTop(mask: number, n: number, shift: number): number {
  let out = 0;
  for (let r = 12; r >= 0 && n > 0; r--) {
    if (mask & (1 << r)) {
      out |= r << shift;
      shift -= 4;
      n--;
    }
  }
  return out;
}

const counts = new Uint8Array(13);

/**
 * Fast path: rank of the best 5-card hand among `codes[0..count)` (integer card codes, 5–7 cards).
 * No allocation; safe to call in tight loops.
 */
export function rankCardCodes(codes: ArrayLike<number>, count: number = codes.length): number {
  counts.fill(0);
  let s0 = 0;
  let s1 = 0;
  let s2 = 0;
  let s3 = 0;
  for (let i = 0; i < count; i++) {
    const c = codes[i]!;
    const r = c >> 2;
    counts[r]!++;
    const bit = 1 << r;
    switch (c & 3) {
      case 0: s0 |= bit; break;
      case 1: s1 |= bit; break;
      case 2: s2 |= bit; break;
      default: s3 |= bit;
    }
  }
  const all = s0 | s1 | s2 | s3;

  let flush = 0;
  if (POPCOUNT[s0]! >= 5) flush = s0;
  else if (POPCOUNT[s1]! >= 5) flush = s1;
  else if (POPCOUNT[s2]! >= 5) flush = s2;
  else if (POPCOUNT[s3]! >= 5) flush = s3;
  if (flush) {
    const sf = STRAIGHT_TOP[flush]!;
    if (sf >= 0) return (8 << 20) | (sf << 16);
  }

  let quad = -1;
  let trip1 = -1;
  let trip2 = -1;
  let pair1 = -1;
  let pair2 = -1;
  for (let r = 12; r >= 0; r--) {
    const n = counts[r]!;
    if (n === 4) quad = r;
    else if (n === 3) {
      if (trip1 < 0) trip1 = r;
      else if (trip2 < 0) trip2 = r;
    } else if (n === 2) {
      if (pair1 < 0) pair1 = r;
      else if (pair2 < 0) pair2 = r;
    }
  }

  if (quad >= 0) return (7 << 20) | (quad << 16) | packTop(all & ~(1 << quad), 1, 12);
  if (trip1 >= 0 && (trip2 >= 0 || pair1 >= 0)) return (6 << 20) | (trip1 << 16) | (Math.max(trip2, pair1) << 12);
  if (flush) return (5 << 20) | packTop(flush, 5, 16);
  const st = STRAIGHT_TOP[all]!;
  if (st >= 0) return (4 << 20) | (st << 16);
  if (trip1 >= 0) return (3 << 20) | (trip1 << 16) | packTop(all & ~(1 << trip1), 2, 12);
  if (pair2 >= 0) return (2 << 20) | (pair1 << 16) | (pair2 << 12) | packTop(all & ~(1 << pair1) & ~(1 << pair2), 1, 8);
  if (pair1 >= 0) return (1 << 20) | (pair1 << 16) | packTop(all & ~(1 << pair1), 3, 12);
  return packTop(all, 5, 16);
}

export function handCategoryOf(rank: number): HandCategory {
  return HAND_CATEGORIES[rank >> 20]!;
}

/** The five rank indices of the hand in significance order (wheel = 5,4,3,2,A). */
function fiveRanks(rank: number): number[] {
  const n = (k: number) => (rank >> (16 - 4 * k)) & 15;
  switch (rank >> 20) {
    case 1: return [n(0), n(0), n(1), n(2), n(3)];
    case 2: return [n(0), n(0), n(1), n(1), n(2)];
    case 3: return [n(0), n(0), n(0), n(1), n(2)];
    case 4:
    case 8: {
      const top = n(0);
      return top === 3 ? [3, 2, 1, 0, 12] : [top, top - 1, top - 2, top - 3, top - 4];
    }
    case 6: return [n(0), n(0), n(0), n(1), n(1)];
    case 7: return [n(0), n(0), n(0), n(0), n(1)];
    default: return [n(0), n(1), n(2), n(3), n(4)];
  }
}

/** Human-readable English description of a packed rank. */
export function describeHandRank(rank: number): string {
  const n = (k: number) => (rank >> (16 - 4 * k)) & 15;
  const name = (k: number) => RANK_NAMES[n(k)]!;
  const plural = (k: number) => RANK_PLURALS[n(k)]!;
  switch (rank >> 20) {
    case 0: return `High Card, ${name(0)}`;
    case 1: return `Pair of ${plural(0)}`;
    case 2: return `Two Pair, ${plural(0)} and ${plural(1)}`;
    case 3: return `Three of a Kind, ${plural(0)}`;
    case 4: return `Straight, ${name(0)} high`;
    case 5: return `Flush, ${name(0)} high`;
    case 6: return `Full House, ${plural(0)} over ${plural(1)}`;
    case 7: return `Four of a Kind, ${plural(0)}`;
    default: return n(0) === 12 ? "Royal Flush" : `Straight Flush, ${name(0)} high`;
  }
}

/** Rank only (no allocation beyond the code conversion). Accepts 5–7 cards. */
export function handRank(cards: readonly Card[]): number {
  if (cards.length < 5 || cards.length > 7) throw new RangeError(`Expected 5-7 cards, got ${cards.length}`);
  return rankCardCodes(cards.map(cardCode));
}

/** Full evaluation: rank, category, best five cards and description. Accepts 5–7 distinct cards. */
export function evaluateHand(cards: readonly Card[]): HandEvaluation {
  if (cards.length < 5 || cards.length > 7) throw new RangeError(`Expected 5-7 cards, got ${cards.length}`);
  const codes = cards.map(cardCode);
  if (new Set(codes).size !== codes.length) throw new RangeError("Duplicate cards");
  const rank = rankCardCodes(codes);
  const cat = rank >> 20;

  // Flush-type hands must take their cards from the flush suit.
  let suit = -1;
  if (cat === 5 || cat === 8) {
    const perSuit = [0, 0, 0, 0];
    for (const c of codes) perSuit[c & 3]!++;
    suit = perSuit.findIndex((k) => k >= 5);
  }
  const used = new Array<boolean>(codes.length).fill(false);
  const best: Card[] = [];
  for (const r of fiveRanks(rank)) {
    // Prefer the highest-coded matching card so results are deterministic.
    let pick = -1;
    for (let i = 0; i < codes.length; i++) {
      const c = codes[i]!;
      if (used[i] || c >> 2 !== r || (suit >= 0 && (c & 3) !== suit)) continue;
      if (pick < 0 || c > codes[pick]!) pick = i;
    }
    used[pick] = true;
    best.push(cardFromCode(codes[pick]!));
  }
  return { rank, category: HAND_CATEGORIES[cat]!, cards: best, description: describeHandRank(rank) };
}

/** Comparator: positive when `a` beats `b`, 0 on a tie. */
export function compareHands(a: readonly Card[], b: readonly Card[]): number {
  return handRank(a) - handRank(b);
}
