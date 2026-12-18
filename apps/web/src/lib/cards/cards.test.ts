import { describe, expect, it } from "vitest";
import { RANKS, cardFromIndex, cardIndex, fullDeck } from "./deck";
import { BACK_INDEX, CARD_ASPECT, atlasUv, cardFaceLayout, pipLayout, pipPixel } from "./layout";

describe("deck", () => {
  it("has 52 unique cards with a stable atlas index", () => {
    const deck = fullDeck();
    expect(new Set(deck.map((c) => `${c.rank}${c.suit}`)).size).toBe(52);
    deck.forEach((c, i) => expect(cardIndex(c)).toBe(i));
    expect(cardFromIndex(51)).toEqual({ rank: "A", suit: "c" });
  });
});

describe("card face layout", () => {
  it("uses the standard pip count for number cards and a centerpiece for A/J/Q/K", () => {
    for (const r of RANKS) {
      const n = Number(r);
      expect(pipLayout(r).length).toBe(Number.isNaN(n) ? 0 : n);
    }
  });

  it("keeps every pip inside the card, clear of the corner indices, and inverts the lower half", () => {
    const w = 196, h = 276;
    const L = cardFaceLayout(w, h);
    for (const r of RANKS) {
      for (const p of pipLayout(r)) {
        const { x, y } = pipPixel(p, L.pipArea);
        expect(x - L.pipSize / 2).toBeGreaterThan(L.cornerRank.x + L.cornerRank.size * 0.3);
        expect(x + L.pipSize / 2).toBeLessThan(w);
        expect(y - L.pipSize / 2).toBeGreaterThan(0);
        expect(y + L.pipSize / 2).toBeLessThan(h);
        expect(p.inverted).toBe(p.y > 0.5);
      }
    }
    expect(h / w).toBeCloseTo(CARD_ASPECT, 1);
  });

  it("maps atlas cells to non-overlapping UV rectangles", () => {
    const a = atlasUv(0);
    const b = atlasUv(1);
    const back = atlasUv(BACK_INDEX);
    expect(a.u1).toBeLessThanOrEqual(b.u0);
    expect(a.v1).toBeLessThanOrEqual(1);
    expect(back.v0).toBeGreaterThanOrEqual(0);
    expect(back.v1).toBeLessThan(atlasUv(51).v0 + 1e-9);
  });
});
