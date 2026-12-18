export const RANKS = ["2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K", "A"] as const;
export const SUITS = ["s", "h", "d", "c"] as const;
export type Rank = (typeof RANKS)[number];
export type Suit = (typeof SUITS)[number];

export interface Card {
  rank: Rank;
  suit: Suit;
}

export const SUIT_NAMES: Record<Suit, string> = { s: "spades", h: "hearts", d: "diamonds", c: "clubs" };
export const isRed = (s: Suit) => s === "h" || s === "d";

/** 0..51, suit-major. Also the card's cell in the texture atlas. */
export function cardIndex(c: Card): number {
  return SUITS.indexOf(c.suit) * 13 + RANKS.indexOf(c.rank);
}

export function cardFromIndex(i: number): Card {
  if (!Number.isInteger(i) || i < 0 || i > 51) throw new RangeError(`bad card index ${i}`);
  return { rank: RANKS[i % 13]!, suit: SUITS[Math.floor(i / 13)]! };
}

export function fullDeck(): Card[] {
  return Array.from({ length: 52 }, (_, i) => cardFromIndex(i));
}

export function cardLabel(c: Card): string {
  const rankName: Record<string, string> = { J: "Jack", Q: "Queen", K: "King", A: "Ace" };
  return `${rankName[c.rank] ?? c.rank} of ${SUIT_NAMES[c.suit]}`;
}
