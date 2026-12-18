/**
 * Playing cards for the play-chip Hold'em engine.
 *
 * A card is a two-character string: rank ("2".."9", "T", "J", "Q", "K", "A") followed by suit
 * ("c", "d", "h", "s"), e.g. "As", "Td", "7c". Strings keep the persisted JSON readable and map
 * directly onto client textures. Internally the evaluator works on integer codes
 * (`rankIndex * 4 + suitIndex`, 0..51) for speed; see `cardCode` / `cardFromCode`.
 */

export const CARD_RANKS = ["2", "3", "4", "5", "6", "7", "8", "9", "T", "J", "Q", "K", "A"] as const;
export const CARD_SUITS = ["c", "d", "h", "s"] as const;

export type CardRank = (typeof CARD_RANKS)[number];
export type CardSuit = (typeof CARD_SUITS)[number];
export type Card = `${CardRank}${CardSuit}`;

const SUIT_SYMBOLS: Record<CardSuit, string> = { c: "♣", d: "♦", h: "♥", s: "♠" };

/** All 52 cards in code order (index === code). */
export const FULL_DECK: readonly Card[] = Object.freeze(
  CARD_RANKS.flatMap((r) => CARD_SUITS.map((s) => `${r}${s}` as Card)),
);

const CODE_BY_CARD: Record<string, number> = Object.fromEntries(FULL_DECK.map((c, i) => [c, i]));

export function isCard(value: unknown): value is Card {
  return typeof value === "string" && CODE_BY_CARD[value] !== undefined;
}

/** Integer code 0..51 (`rank * 4 + suit`, rank 0 = deuce, 12 = ace). Throws on an invalid card. */
export function cardCode(card: Card): number {
  const code = CODE_BY_CARD[card];
  if (code === undefined) throw new RangeError(`Invalid card: ${String(card)}`);
  return code;
}

export function cardFromCode(code: number): Card {
  const card = FULL_DECK[code];
  if (card === undefined) throw new RangeError(`Invalid card code: ${code}`);
  return card;
}

/** Rank index 0 (deuce) .. 12 (ace). */
export function cardRankIndex(card: Card): number {
  return cardCode(card) >> 2;
}

/**
 * Lenient parser: accepts "As", "as", "AS", "10s", "A♠", " td ". Returns the canonical `Card`.
 * Throws a `RangeError` for anything else.
 */
export function parseCard(input: string): Card {
  let s = input.trim();
  if (s.startsWith("10")) s = "T" + s.slice(2);
  if (s.length !== 2) throw new RangeError(`Invalid card: ${input}`);
  const rank = s[0]!.toUpperCase();
  let suit = s[1]!;
  for (const [k, sym] of Object.entries(SUIT_SYMBOLS)) if (suit === sym) suit = k;
  const card = `${rank}${suit.toLowerCase()}`;
  if (!isCard(card)) throw new RangeError(`Invalid card: ${input}`);
  return card;
}

/** "As" -> "A♠" (pretty) or "As" (plain). "T" is rendered as "10" in pretty mode. */
export function cardToString(card: Card, pretty = false): string {
  if (!isCard(card)) throw new RangeError(`Invalid card: ${String(card)}`);
  if (!pretty) return card;
  const rank = card[0] === "T" ? "10" : card[0]!;
  return rank + SUIT_SYMBOLS[card[1] as CardSuit];
}

/** A fresh, ordered 52-card deck. */
export function createDeck(): Card[] {
  return FULL_DECK.slice();
}

/**
 * Fisher–Yates shuffle of a fresh deck. `rng` must return a uniform float in [0, 1); the server
 * passes a crypto-backed source, tests pass a seeded PRNG.
 */
export function shuffleDeck(rng: () => number): Card[] {
  const deck = createDeck();
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.min(i, Math.floor(rng() * (i + 1))); // guard against a misbehaving rng returning 1
    const tmp = deck[i]!;
    deck[i] = deck[j]!;
    deck[j] = tmp;
  }
  return deck;
}
