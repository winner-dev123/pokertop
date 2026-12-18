#!/usr/bin/env node
/**
 * Clean, white, smooth teeth for AI-generated characters whose teeth are painted
 * into the base color texture.
 *
 *   node src/whiten-teeth.mjs --glb avatar.glb --texture in.png --out out.png --mouth x,y,z [--debug crop.png]
 *
 * --mouth is the centre of the mouth opening in the GLB's space (metres). Only
 * texels belonging to triangles in a small box around it are considered, so the
 * rest of the atlas is untouched. Inside that region, tooth texels (bright, low
 * saturation) are selected, small gaps/stains between teeth are closed, and the
 * result is recoloured near-white with a little shading kept so the mouth still
 * has depth. Lips and gums (saturated pinks/reds) are left alone.
 */
import { parseArgs } from "node:util";
import { NodeIO } from "@gltf-transform/core";
import { EXTMeshoptCompression, EXTTextureWebP, KHRMeshQuantization } from "@gltf-transform/extensions";
import { MeshoptDecoder } from "meshoptimizer";
import sharp from "sharp";

const { values: a } = parseArgs({
  options: {
    glb: { type: "string" }, texture: { type: "string" }, out: { type: "string" }, mouth: { type: "string" },
    debug: { type: "string" },
    "half-width": { type: "string", default: "0.03" }, "half-height": { type: "string", default: "0.018" },
    "min-value": { type: "string", default: "0.78" }, "max-sat": { type: "string", default: "0.17" },
  },
});
if (!a.glb || !a.texture || !a.out || !a.mouth) {
  console.error("usage: --glb <avatar.glb> --texture <in.png> --out <out.png> --mouth x,y,z [--debug crop.png]");
  process.exit(1);
}
const [mx, my, mz] = a.mouth.split(",").map(Number);
const hw = Number(a["half-width"]), hh = Number(a["half-height"]);
const minV = Number(a["min-value"]), maxS = Number(a["max-sat"]);

// 1. Mouth triangles → UV polygons.
await MeshoptDecoder.ready;
const io = new NodeIO().registerExtensions([EXTMeshoptCompression, KHRMeshQuantization, EXTTextureWebP])
  .registerDependencies({ "meshopt.decoder": MeshoptDecoder });
const doc = await io.read(a.glb);
const { width: W, height: H } = await sharp(a.texture).metadata();
const polys = [];
for (const node of doc.getRoot().listNodes()) {
  const mesh = node.getMesh();
  if (!mesh) continue;
  const m = node.getWorldMatrix();
  for (const p of mesh.listPrimitives()) {
    const pos = p.getAttribute("POSITION"), uv = p.getAttribute("TEXCOORD_0"), idx = p.getIndices()?.getArray();
    if (!pos || !uv || !idx) continue;
    const P = (i) => { const v = pos.getElement(i, [0, 0, 0]); return [m[0] * v[0] + m[4] * v[1] + m[8] * v[2] + m[12], m[1] * v[0] + m[5] * v[1] + m[9] * v[2] + m[13], m[2] * v[0] + m[6] * v[1] + m[10] * v[2] + m[14]]; };
    for (let k = 0; k < idx.length; k += 3) {
      const A = P(idx[k]), B = P(idx[k + 1]), C = P(idx[k + 2]);
      const cx = (A[0] + B[0] + C[0]) / 3, cy = (A[1] + B[1] + C[1]) / 3, cz = (A[2] + B[2] + C[2]) / 3;
      if (Math.abs(cx - mx) > hw || Math.abs(cy - my) > hh || cz < mz - 0.035 || cz > mz + 0.03) continue;
      polys.push([idx[k], idx[k + 1], idx[k + 2]].map((i) => { const t = uv.getElement(i, [0, 0]); return [t[0] * W, t[1] * H]; }));
    }
  }
}
if (!polys.length) throw new Error("no triangles near --mouth; check the coordinates");

// 2. Rasterize region mask (slightly dilated by the stroke so island edges are covered).
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><g fill="#fff" stroke="#fff" stroke-width="2">${
  polys.map((p) => `<polygon points="${p.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ")}"/>`).join("")}</g></svg>`;
// Dilate generously: the mouth box only needs to *find* the teeth island; colour tests do the selecting.
const region = await sharp(Buffer.from(svg)).flatten({ background: "#000" }).extractChannel(0)
  .blur(Math.max(2, W / 400)).raw().toBuffer(); // "inside" = value >= 8 (sharp would threshold before blurring)
const rgb = await sharp(a.texture).removeAlpha().raw().toBuffer();
if (region.length !== W * H || rgb.length !== W * H * 3) throw new Error("unexpected buffer layout");

// 3. Tooth texels: bright and unsaturated, inside the mouth region.
const N = W * H;
let tooth = new Uint8Array(N);
for (let i = 0; i < N; i++) {
  if (region[i] < 8) continue;
  const r = rgb[i * 3] / 255, g = rgb[i * 3 + 1] / 255, b = rgb[i * 3 + 2] / 255;
  const v = Math.max(r, g, b), s = v ? (v - Math.min(r, g, b)) / v : 0;
  // Teeth are near-neutral in red/green; skin and lips/gums are clearly red-shifted (g/r ≈ 0.8 or less).
  if (v >= minV && s <= maxS && g >= r * 0.88) tooth[i] = 1;
}
// 4. Morphological helpers (used to close gaps between teeth below).
const morph = (src, rad, dilate) => {
  const dst = new Uint8Array(N);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x;
    if (region[i] < 8) { dst[i] = src[i]; continue; }
    let hit = !dilate;
    for (let dy = -rad; dy <= rad && hit !== dilate; dy++) for (let dx = -rad; dx <= rad; dx++) {
      const yy = y + dy, xx = x + dx;
      if (yy < 0 || yy >= H || xx < 0 || xx >= W) continue;
      if (dilate ? src[yy * W + xx] : !src[yy * W + xx]) { hit = dilate; break; }
    }
    dst[i] = hit ? 1 : 0;
  }
  return dst;
};
const rad = Math.max(1, Math.round(W / 1024));
const count0 = tooth.reduce((s, v) => s + v, 0);
// Keep the tooth row: the largest connected component plus pieces close to it
// (other pale texels in the mouth region, e.g. eye whites or highlights, are dropped).
{
  const label = new Int32Array(N), comps = [];
  const stack = [];
  for (let i = 0; i < N; i++) {
    if (!tooth[i] || label[i]) continue;
    const c = { id: comps.length + 1, n: 0, x0: W, y0: H, x1: 0, y1: 0 };
    comps.push(c); label[i] = c.id; stack.push(i);
    while (stack.length) {
      const j = stack.pop(), x = j % W, y = (j / W) | 0;
      c.n++; c.x0 = Math.min(c.x0, x); c.y0 = Math.min(c.y0, y); c.x1 = Math.max(c.x1, x); c.y1 = Math.max(c.y1, y);
      for (const k of [x > 0 ? j - 1 : -1, x < W - 1 ? j + 1 : -1, y > 0 ? j - W : -1, y < H - 1 ? j + W : -1])
        if (k >= 0 && tooth[k] && !label[k]) { label[k] = c.id; stack.push(k); }
    }
  }
  // A handful of pale texels is a highlight, not a visible tooth row.
  if (!comps.length || Math.max(...comps.map((c) => c.n)) < N / 100000) {
    await sharp(a.texture).toFile(a.out);
    console.log(JSON.stringify({ triangles: polys.length, toothTexels: 0, skipped: "no teeth visible" }));
    process.exit(0);
  }
  const big = comps.reduce((m, c) => (c.n > m.n ? c : m), comps[0]);
  const near = W / 400;
  const keep = new Set(comps.filter((c) => c.n >= big.n * 0.02 && c.x0 < big.x1 + near && c.x1 > big.x0 - near && c.y0 < big.y1 + near && c.y1 > big.y0 - near).map((c) => c.id));
  for (let i = 0; i < N; i++) if (tooth[i] && !keep.has(label[i])) tooth[i] = 0;
}
// Hysteresis: grow from the strict core into connected texels that pass a looser tooth test
// (shaded teeth toward the mouth corners, tinted gap lines). Lips/gums/skin stop the growth.
{
  const loose = (i) => {
    const r = rgb[i * 3], g = rgb[i * 3 + 1], b = rgb[i * 3 + 2];
    const v = Math.max(r, g, b);
    return v >= 150 && (v - Math.min(r, g, b)) / v <= 0.3 && g >= r * 0.86;
  };
  const stack = [];
  for (let i = 0; i < N; i++) if (tooth[i]) stack.push(i);
  // Growth may hop over up to `rad` texels of thin dark gap line between two teeth (never over red
  // lip texels); the hopped texels become tooth too. Lips are far thicker than `rad`, so skin is out of reach.
  const lip = (i) => rgb[i * 3 + 1] < rgb[i * 3] * 0.6;
  while (stack.length) {
    const j = stack.pop(), x = j % W, y = (j / W) | 0;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      for (let d = 1; d <= rad; d++) {
        const xx = x + dx * d, yy = y + dy * d;
        if (xx < 0 || xx >= W || yy < 0 || yy >= H) break;
        const k = yy * W + xx;
        if (region[k] < 8 || lip(k)) break;
        if (tooth[k]) break;
        if (loose(k)) {
          for (let e = 1; e <= d; e++) { const m = (y + dy * e) * W + (x + dx * e); if (!tooth[m]) { tooth[m] = 1; stack.push(m); } }
          break;
        }
      }
    }
  }
}
// Close small gaps/stains between teeth, but never paint over lips or gums (red-shifted texels).
{
  const closed = morph(morph(tooth, rad, true), rad, false);
  for (let i = 0; i < N; i++) {
    if (!closed[i] || tooth[i] || region[i] < 8) continue;
    if (rgb[i * 3 + 1] >= rgb[i * 3] * 0.6) tooth[i] = 1;
  }
}
const count = tooth.reduce((s, v) => s + v, 0);

// 5. Recolour: near-white with gentle, smoothed shading; feathered edges.
const lum = new Float32Array(N);
for (let i = 0; i < N; i++) lum[i] = (0.299 * rgb[i * 3] + 0.587 * rgb[i * 3 + 1] + 0.114 * rgb[i * 3 + 2]) / 255;
const maskImg = await sharp(Buffer.from(tooth.map((v) => v * 255)), { raw: { width: W, height: H, channels: 1 } }).blur(0.8).extractChannel(0).raw().toBuffer();
const lumImg = await sharp(Buffer.from(lum.map((v) => Math.round(v * 255))), { raw: { width: W, height: H, channels: 1 } }).blur(rad * 3).extractChannel(0).raw().toBuffer();
if (maskImg.length !== N || lumImg.length !== N) throw new Error("unexpected mask layout");
let maxL = 0;
for (let i = 0; i < N; i++) if (tooth[i]) maxL = Math.max(maxL, lumImg[i]);
const out = Buffer.from(rgb);
for (let i = 0; i < N; i++) {
  const w = maskImg[i] / 255;
  if (w <= 0 || region[i] < 8) continue;
  const shade = 0.9 + 0.1 * Math.min(1, lumImg[i] / (maxL || 255)); // keep a hint of depth
  const white = [252 * shade, 252 * shade, 250 * shade];
  for (let c = 0; c < 3; c++) out[i * 3 + c] = Math.round(rgb[i * 3 + c] * (1 - w) + white[c] * w);
}
await sharp(out, { raw: { width: W, height: H, channels: 3 } }).png().toFile(a.out);

if (a.debug) {
  // Crop around the detected tooth texels (before | after), enlarged for review.
  let x0 = W, y0 = H, x1 = 0, y1 = 0;
  for (let i = 0; i < N; i++) if (tooth[i]) { const x = i % W, y = (i / W) | 0; x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  const pad = Math.round(W / 200);
  const box = { left: Math.max(0, x0 - pad), top: Math.max(0, y0 - pad) };
  box.width = Math.min(W - box.left, x1 - x0 + 2 * pad); box.height = Math.min(H - box.top, y1 - y0 + 2 * pad);
  console.error("tooth bbox", { x0, y0, x1, y1 });
  const before = await sharp(rgb, { raw: { width: W, height: H, channels: 3 } }).extract(box).png().toBuffer();
  const after = await sharp(out, { raw: { width: W, height: H, channels: 3 } }).extract(box).png().toBuffer();
  const maskCrop = await sharp(Buffer.from(tooth.map((v) => v * 255)), { raw: { width: W, height: H, channels: 1 } }).extract(box).toColourspace("srgb").png().toBuffer();
  const z = Math.max(1, Math.floor(500 / box.width));
  const up = (b) => sharp(b).resize(box.width * z, box.height * z, { kernel: "nearest" }).png().toBuffer();
  await sharp({ create: { width: box.width * z * 3 + 12, height: box.height * z, channels: 3, background: "#08f" } })
    .composite([{ input: await up(before), left: 0, top: 0 }, { input: await up(after), left: box.width * z + 6, top: 0 },
      { input: await up(maskCrop), left: 2 * (box.width * z + 6), top: 0 }]).png().toFile(a.debug);
}
console.log(JSON.stringify({ triangles: polys.length, toothTexels: count0, afterClose: count, size: [W, H] }));
