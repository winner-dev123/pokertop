import { type Card, fullDeck } from "../cards/deck";
import { shuffle } from "../rng";

export type DemoEvent =
  | { t: number; kind: "hole"; seat: number; card: 0 | 1 }
  | { t: number; kind: "reveal-own" }
  | { t: number; kind: "bets" }
  | { t: number; kind: "board"; index: number }
  | { t: number; kind: "collect" };

export interface DemoDeal {
  holes: Map<number, [Card, Card]>;
  board: Card[];
  events: DemoEvent[];
  duration: number;
}

/**
 * Purely cosmetic deal animation for sandbox mode. Generates a local shuffle and a
 * timeline; it has no connection to any real hand, balance or provider state.
 */
export function buildDemoDeal(seats: readonly number[], rand: () => number): DemoDeal {
  const deck = shuffle(fullDeck(), rand);
  let k = 0;
  const holes = new Map<number, [Card, Card]>();
  for (const s of seats) holes.set(s, [deck[k++]!, deck[k++]!]);
  k++; // burn
  const board = [deck[k++]!, deck[k++]!, deck[k++]!];
  k++;
  board.push(deck[k++]!);
  k++;
  board.push(deck[k++]!);

  const events: DemoEvent[] = [];
  let t = 0.3;
  for (const round of [0, 1] as const) {
    for (const s of seats) {
      events.push({ t, kind: "hole", seat: s, card: round });
      t += 0.16;
    }
  }
  events.push({ t: t + 0.3, kind: "reveal-own" });
  t += 1.1;
  events.push({ t, kind: "bets" });
  t += 1.4;
  for (let i = 0; i < 3; i++) events.push({ t: t + i * 0.25, kind: "board", index: i });
  t += 2.2;
  events.push({ t, kind: "board", index: 3 });
  t += 1.8;
  events.push({ t, kind: "board", index: 4 });
  t += 1.6;
  events.push({ t, kind: "collect" });
  return { holes, board, events, duration: t + 1.2 };
}
