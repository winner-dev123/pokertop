import { type Rank, type Suit, cardFromIndex, isRed } from "./deck";
import { ATLAS_COLS, ATLAS_ROWS, BACK_INDEX, cardFaceLayout, isCourt, pipLayout, pipPixel } from "./layout";

export const CELL_W = 200;
export const CELL_H = 280;

const INK_RED = "#a3242a";
const INK_DARK = "#12161d";
const PAPER = "#f6f3ec";
const GOLD = "#c9a96e";
const OBSIDIAN = "#0b0e13";
const SERIF = "Georgia, 'Times New Roman', serif";

/** Suit glyphs as vector paths in a unit box centered on the origin (y down). */
export function traceSuit(ctx: CanvasRenderingContext2D, suit: Suit): void {
  ctx.beginPath();
  switch (suit) {
    case "h":
      ctx.moveTo(0, 0.42);
      ctx.bezierCurveTo(-0.15, 0.25, -0.5, 0.05, -0.42, -0.15);
      ctx.bezierCurveTo(-0.35, -0.38, -0.08, -0.38, 0, -0.18);
      ctx.bezierCurveTo(0.08, -0.38, 0.35, -0.38, 0.42, -0.15);
      ctx.bezierCurveTo(0.5, 0.05, 0.15, 0.25, 0, 0.42);
      break;
    case "d":
      ctx.moveTo(0, -0.46);
      ctx.quadraticCurveTo(0.12, -0.18, 0.34, 0);
      ctx.quadraticCurveTo(0.12, 0.18, 0, 0.46);
      ctx.quadraticCurveTo(-0.12, 0.18, -0.34, 0);
      ctx.quadraticCurveTo(-0.12, -0.18, 0, -0.46);
      break;
    case "s":
      ctx.moveTo(0, -0.45);
      ctx.bezierCurveTo(-0.15, -0.25, -0.5, -0.05, -0.42, 0.15);
      ctx.bezierCurveTo(-0.35, 0.34, -0.1, 0.32, 0, 0.17);
      ctx.bezierCurveTo(0.1, 0.32, 0.35, 0.34, 0.42, 0.15);
      ctx.bezierCurveTo(0.5, -0.05, 0.15, -0.25, 0, -0.45);
      ctx.moveTo(0, 0.1);
      ctx.lineTo(-0.15, 0.46);
      ctx.lineTo(0.15, 0.46);
      ctx.closePath();
      break;
    case "c":
      ctx.moveTo(0.17, -0.2);
      ctx.arc(0, -0.2, 0.17, 0, Math.PI * 2);
      ctx.moveTo(-0.03, 0.08);
      ctx.arc(-0.2, 0.08, 0.17, 0, Math.PI * 2);
      ctx.moveTo(0.37, 0.08);
      ctx.arc(0.2, 0.08, 0.17, 0, Math.PI * 2);
      ctx.moveTo(0, -0.05);
      ctx.lineTo(-0.14, 0.46);
      ctx.lineTo(0.14, 0.46);
      ctx.closePath();
      break;
  }
}

function drawSuit(ctx: CanvasRenderingContext2D, suit: Suit, x: number, y: number, size: number, inverted = false): void {
  ctx.save();
  ctx.translate(x, y);
  if (inverted) ctx.rotate(Math.PI);
  ctx.scale(size, size);
  traceSuit(ctx, suit);
  ctx.fill("nonzero");
  ctx.restore();
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function drawFace(ctx: CanvasRenderingContext2D, rank: Rank, suit: Suit, w: number, h: number): void {
  const L = cardFaceLayout(w, h);
  const ink = isRed(suit) ? INK_RED : INK_DARK;
  roundRect(ctx, 0, 0, w, h, w * 0.07);
  ctx.fillStyle = PAPER;
  ctx.fill();
  ctx.strokeStyle = "rgba(0,0,0,0.12)";
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.fillStyle = ink;

  const corner = () => {
    ctx.font = `600 ${L.cornerRank.size}px ${SERIF}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(rank, L.cornerRank.x, L.cornerRank.y, w * 0.2);
    drawSuit(ctx, suit, L.cornerSuit.x, L.cornerSuit.y, L.cornerSuit.size);
  };
  corner();
  ctx.save();
  ctx.translate(w, h);
  ctx.rotate(Math.PI);
  corner();
  ctx.restore();

  if (rank === "A") {
    drawSuit(ctx, suit, w / 2, h / 2, w * 0.42);
    return;
  }
  if (isCourt(rank)) {
    const c = L.center;
    ctx.strokeStyle = GOLD;
    ctx.lineWidth = 3;
    roundRect(ctx, c.x, c.y, c.w, c.h, 8);
    ctx.stroke();
    ctx.lineWidth = 1;
    roundRect(ctx, c.x + 6, c.y + 6, c.w - 12, c.h - 12, 5);
    ctx.stroke();
    ctx.fillStyle = ink;
    ctx.font = `600 ${c.h * 0.36}px ${SERIF}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(rank, w / 2, h / 2);
    drawSuit(ctx, suit, w / 2, c.y + c.h * 0.17, c.w * 0.24);
    drawSuit(ctx, suit, w / 2, c.y + c.h * 0.83, c.w * 0.24, true);
    return;
  }
  for (const p of pipLayout(rank)) {
    const { x, y } = pipPixel(p, L.pipArea);
    drawSuit(ctx, suit, x, y, L.pipSize, p.inverted);
  }
}

function drawBack(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  roundRect(ctx, 0, 0, w, h, w * 0.07);
  ctx.fillStyle = OBSIDIAN;
  ctx.fill();
  ctx.save();
  roundRect(ctx, w * 0.07, w * 0.07, w - w * 0.14, h - w * 0.14, w * 0.04);
  ctx.clip();
  ctx.fillStyle = "#121821";
  ctx.fillRect(0, 0, w, h);
  // Fine diamond lattice.
  ctx.strokeStyle = "rgba(201,169,110,0.22)";
  ctx.lineWidth = 1;
  const step = 14;
  for (let i = -h; i < w + h; i += step) {
    ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i + h, h); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(i, h); ctx.lineTo(i + h, 0); ctx.stroke();
  }
  ctx.restore();
  ctx.strokeStyle = GOLD;
  ctx.lineWidth = 2.5;
  roundRect(ctx, w * 0.07, w * 0.07, w - w * 0.14, h - w * 0.14, w * 0.04);
  ctx.stroke();
  // Medallion.
  ctx.beginPath();
  ctx.arc(w / 2, h / 2, w * 0.2, 0, Math.PI * 2);
  ctx.fillStyle = OBSIDIAN;
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.fillStyle = GOLD;
  ctx.font = `600 ${w * 0.15}px 'Space Grotesk', 'Segoe UI', sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("PT", w / 2, h / 2 + 1);
}

/** Draws all 52 faces plus the back into one atlas canvas (13 × 5 cells). */
export function drawCardAtlas(): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = ATLAS_COLS * CELL_W;
  canvas.height = ATLAS_ROWS * CELL_H;
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;
  const pad = 2;
  for (let i = 0; i <= BACK_INDEX; i++) {
    const col = i % ATLAS_COLS;
    const row = Math.floor(i / ATLAS_COLS);
    ctx.save();
    ctx.translate(col * CELL_W + pad, row * CELL_H + pad);
    if (i === BACK_INDEX) drawBack(ctx, CELL_W - pad * 2, CELL_H - pad * 2);
    else {
      const c = cardFromIndex(i);
      drawFace(ctx, c.rank, c.suit, CELL_W - pad * 2, CELL_H - pad * 2);
    }
    ctx.restore();
  }
  return canvas;
}
