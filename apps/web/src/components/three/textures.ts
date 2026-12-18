"use client";
import { useEffect, useMemo } from "react";
import * as THREE from "three";
import { mulberry32 } from "@/lib/rng";

type Draw = (ctx: CanvasRenderingContext2D, w: number, h: number) => void;

export function makeCanvasTexture(w: number, h: number, draw: Draw, opts: { repeat?: [number, number]; srgb?: boolean } = {}): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d");
  if (ctx) draw(ctx, w, h);
  const tex = new THREE.CanvasTexture(c);
  if (opts.srgb !== false) tex.colorSpace = THREE.SRGBColorSpace;
  if (opts.repeat) {
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(...opts.repeat);
  }
  tex.anisotropy = 4;
  return tex;
}

/** Memoized canvas texture, disposed on unmount. */
export function useCanvasTexture(key: string, w: number, h: number, draw: Draw, opts?: { repeat?: [number, number]; srgb?: boolean }): THREE.CanvasTexture {
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const tex = useMemo(() => makeCanvasTexture(w, h, draw, opts), [key]);
  useEffect(() => () => tex.dispose(), [tex]);
  return tex;
}

export const drawMarble: Draw = (ctx, w, h) => {
  const rand = mulberry32(7);
  ctx.fillStyle = "#0a0b0d";
  ctx.fillRect(0, 0, w, h);
  for (let i = 0; i < 2500; i++) {
    ctx.fillStyle = `rgba(255,255,255,${rand() * 0.025})`;
    ctx.fillRect(rand() * w, rand() * h, 2 + rand() * 6, 2 + rand() * 6);
  }
  for (let v = 0; v < 22; v++) {
    ctx.strokeStyle = `rgba(${200 + rand() * 40},${200 + rand() * 30},${190 + rand() * 30},${0.05 + rand() * 0.12})`;
    ctx.lineWidth = 0.6 + rand() * 1.6;
    ctx.beginPath();
    let x = rand() * w;
    let y = rand() * h;
    ctx.moveTo(x, y);
    for (let s = 0; s < 8; s++) {
      const nx = x + (rand() - 0.3) * w * 0.25;
      const ny = y + (rand() - 0.5) * h * 0.25;
      ctx.quadraticCurveTo(x + (rand() - 0.5) * 80, y + (rand() - 0.5) * 80, nx, ny);
      x = nx;
      y = ny;
    }
    ctx.stroke();
  }
  // Tile seams.
  ctx.strokeStyle = "rgba(0,0,0,0.55)";
  ctx.lineWidth = 2;
  ctx.strokeRect(0, 0, w, h);
};

export const drawConcrete: Draw = (ctx, w, h) => {
  const rand = mulberry32(11);
  ctx.fillStyle = "#3b3936";
  ctx.fillRect(0, 0, w, h);
  for (let i = 0; i < 9000; i++) {
    const g = 40 + rand() * 50;
    ctx.fillStyle = `rgba(${g},${g - 2},${g - 5},${0.15 + rand() * 0.2})`;
    ctx.fillRect(rand() * w, rand() * h, 1 + rand() * 3, 1 + rand() * 3);
  }
  for (let i = 0; i < 40; i++) {
    ctx.fillStyle = `rgba(10,8,6,${rand() * 0.12})`;
    ctx.beginPath();
    ctx.arc(rand() * w, rand() * h, 10 + rand() * 60, 0, Math.PI * 2);
    ctx.fill();
  }
};

export const drawBrick: Draw = (ctx, w, h) => {
  const rand = mulberry32(5);
  ctx.fillStyle = "#2a1f1a";
  ctx.fillRect(0, 0, w, h);
  const rows = 16;
  const bh = h / rows;
  const bw = w / 4;
  for (let r = 0; r < rows; r++) {
    const off = r % 2 ? bw / 2 : 0;
    for (let c = -1; c < 5; c++) {
      const x = c * bw + off;
      const shade = 70 + rand() * 45;
      ctx.fillStyle = `rgb(${shade + 25},${shade * 0.55},${shade * 0.42})`;
      ctx.fillRect(x + 3, r * bh + 3, bw - 6, bh - 6);
      for (let k = 0; k < 30; k++) {
        ctx.fillStyle = `rgba(0,0,0,${rand() * 0.18})`;
        ctx.fillRect(x + 3 + rand() * (bw - 8), r * bh + 3 + rand() * (bh - 8), 2, 2);
      }
    }
  }
};

export const drawFelt = (accent: string): Draw => (ctx, w, h) => {
  const rand = mulberry32(3);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, w, h);
  for (let i = 0; i < 16000; i++) {
    ctx.fillStyle = `rgba(0,0,0,${rand() * 0.06})`;
    ctx.fillRect(rand() * w, rand() * h, 1.5, 1.5);
  }
  // Cylinder cap UVs are circular: draw rings centered in the texture.
  const cx = w / 2;
  const cy = h / 2;
  ctx.strokeStyle = accent;
  ctx.globalAlpha = 0.75;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(cx, cy, w * 0.36, 0, Math.PI * 2);
  ctx.stroke();
  ctx.globalAlpha = 0.18;
  ctx.fillStyle = "#000000";
  ctx.font = `600 ${w * 0.05}px 'Space Grotesk', 'Segoe UI', sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  // Cylinder-cap UVs map canvas x → world z and canvas up → world +x, so rotate
  // the text -90° to read left-to-right from the default camera.
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(-Math.PI / 2);
  ctx.fillText("POKERTOP", 0, w * 0.13);
  ctx.restore();
  ctx.globalAlpha = 1;
};
