import { RANKS, type Rank } from "./deck";

/** Real poker cards are 63 × 88 mm. */
export const CARD_ASPECT = 88 / 63;
export const ATLAS_COLS = 13;
/** 4 suit rows + 1 row for the card back (cell 0 of row 4). */
export const ATLAS_ROWS = 5;
export const BACK_INDEX = 52;

export interface Pip {
  /** Normalized position inside the pip area, 0..1 (y down). */
  x: number;
  y: number;
  /** Pips in the lower half are drawn upside down, like a real deck. */
  inverted: boolean;
}

const L = 0, C = 0.5, R = 1;
const PIP_GRID: Record<string, Array<[number, number]>> = {
  "2": [[C, 0], [C, 1]],
  "3": [[C, 0], [C, 0.5], [C, 1]],
  "4": [[L, 0], [R, 0], [L, 1], [R, 1]],
  "5": [[L, 0], [R, 0], [C, 0.5], [L, 1], [R, 1]],
  "6": [[L, 0], [R, 0], [L, 0.5], [R, 0.5], [L, 1], [R, 1]],
  "7": [[L, 0], [R, 0], [C, 0.25], [L, 0.5], [R, 0.5], [L, 1], [R, 1]],
  "8": [[L, 0], [R, 0], [C, 0.25], [L, 0.5], [R, 0.5], [C, 0.75], [L, 1], [R, 1]],
  "9": [[L, 0], [R, 0], [L, 1 / 3], [R, 1 / 3], [C, 0.5], [L, 2 / 3], [R, 2 / 3], [L, 1], [R, 1]],
  "10": [[L, 0], [R, 0], [C, 1 / 6], [L, 1 / 3], [R, 1 / 3], [L, 2 / 3], [R, 2 / 3], [C, 5 / 6], [L, 1], [R, 1]],
};

/** Standard pip arrangement. Aces and court cards return [] (drawn as a centerpiece instead). */
export function pipLayout(rank: Rank): Pip[] {
  const grid = PIP_GRID[rank];
  if (!grid) return [];
  return grid.map(([x, y]) => ({ x, y, inverted: y > 0.5 }));
}

export const isCourt = (r: Rank) => r === "J" || r === "Q" || r === "K";

export interface Rect { x: number; y: number; w: number; h: number }

export interface CardFaceLayout {
  /** Top-left index (rank + small suit). The bottom-right one is this rotated 180°. */
  cornerRank: { x: number; y: number; size: number };
  cornerSuit: { x: number; y: number; size: number };
  /** Area pips are distributed over (pip centers lie inside it). */
  pipArea: Rect;
  pipSize: number;
  /** Framed centerpiece for aces and court cards. */
  center: Rect;
}

/** Pixel layout for a card face of size w × h. Pure so it can be unit-tested. */
export function cardFaceLayout(w: number, h: number): CardFaceLayout {
  const cornerW = w * 0.17;
  const pipArea: Rect = { x: w * 0.3, y: h * 0.19, w: w * 0.4, h: h * 0.62 };
  return {
    cornerRank: { x: w * 0.105, y: h * 0.1, size: h * 0.13 },
    cornerSuit: { x: w * 0.105, y: h * 0.205, size: h * 0.075 },
    pipArea,
    pipSize: Math.min(w * 0.19, h * 0.13),
    center: { x: cornerW + w * 0.04, y: h * 0.13, w: w - 2 * (cornerW + w * 0.04), h: h * 0.74 },
  };
}

export function pipPixel(p: Pip, area: Rect): { x: number; y: number } {
  return { x: area.x + p.x * area.w, y: area.y + p.y * area.h };
}

/** UV rectangle of an atlas cell (three.js convention: v = 0 at the bottom, flipY = true). */
export function atlasUv(index: number, insetPx = 1, cellW = 200, cellH = 280): { u0: number; v0: number; u1: number; v1: number } {
  const col = index % ATLAS_COLS;
  const row = Math.floor(index / ATLAS_COLS);
  const W = ATLAS_COLS * cellW;
  const H = ATLAS_ROWS * cellH;
  return {
    u0: (col * cellW + insetPx) / W,
    u1: ((col + 1) * cellW - insetPx) / W,
    v1: 1 - (row * cellH + insetPx) / H,
    v0: 1 - ((row + 1) * cellH - insetPx) / H,
  };
}

