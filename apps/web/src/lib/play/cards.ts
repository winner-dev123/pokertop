import type { Card as EngineCard } from "@pokertop/shared";
import type { Card, Rank, Suit } from "../cards/deck";

/** Engine cards are "Ah", "Td"…; the renderer's deck uses { rank: "10", suit }. */
export function toCard(c: EngineCard): Card {
  const r = c[0]!;
  return { rank: (r === "T" ? "10" : r) as Rank, suit: c[1] as Suit };
}

export function formatChips(n: number): string {
  return n.toLocaleString("en-US");
}
