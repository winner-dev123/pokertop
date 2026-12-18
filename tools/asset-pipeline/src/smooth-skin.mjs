#!/usr/bin/env node
/**
 * Even out blotchy facial skin in an AI-generated base color texture.
 *
 *   node src/smooth-skin.mjs --glb avatar.glb --texture in.png --out out.png --nose x,y,z
 *        [--normal in_normal.png --normal-out out_normal.png] [--sigma 0.01] [--strength 0.9]
 *        [--weights weights.png]
 *
 * AI texturing often leaves dark smudges, uneven patches and mismatched seams on faces.
 * Because a face is cut into many small UV islands, smoothing in texture space would keep
 * the seams; instead every head texel is given its 3D surface position (by rasterizing the
 * head triangles in UV space) and the skin tone is smoothed on the surface in 3D — across
 * seams. Only skin-coloured texels feed the smoothing, so eyes, lashes, brows, lips and hair
 * keep their own colour and are left untouched. Fine detail (< ~2 mm) is kept on top, so the
 * skin does not turn to plastic. Optionally the normal map is flattened over the same skin
 * area to remove baked-in bumps.
 *
 * --glb supplies geometry and UVs (any conversion of the same model, e.g. the current
 * apps/web/public/avatars/<id>.glb); --texture is the source base color with the same UVs.
 */
import { parseArgs } from "node:util";
import { NodeIO } from "@gltf-transform/core";
import { EXTMeshoptCompression, EXTTextureWebP, KHRMeshQuantization } from "@gltf-transform/extensions";
import { MeshoptDecoder } from "meshoptimizer";
import sharp from "sharp";

const { values: a } = parseArgs({
  options: {
    glb: { type: "string" }, texture: { type: "string" }, out: { type: "string" }, nose: { type: "string" },
    normal: { type: "string" }, "normal-out": { type: "string" }, weights: { type: "string" },
    sigma: { type: "string", default: "0.01" }, strength: { type: "string", default: "0.9" },
    detail: { type: "string", default: "0.6" }, "speck-threshold": { type: "string", default: "40" }, "suspect-threshold": { type: "string", default: "50" }, "normal-flatten": { type: "string", default: "0.7" },
    "mirror-eye": { type: "string" }, "mirror-dy": { type: "string", default: "0" }, "mirror-radius": { type: "string", default: "1.25" },
  },
});
if (!a.glb || !a.texture || !a.out || !a.nose) {
  console.error("usage: --glb <avatar.glb> --texture <in.png> --out <out.png> --nose x,y,z [--normal n.png --normal-out o.png]");
  process.exit(1);
}
const nose = a.nose.split(",").map(Number);
const sigma = Number(a.sigma), strength = Number(a.strength), detailK = Number(a.detail);
const headC = [nose[0], nose[1] + 0.03, nose[2] - 0.09], headR = 0.15;

// ---------- 1. triangles → per-texel 3D position ----------
await MeshoptDecoder.ready;
const io = new NodeIO().registerExtensions([EXTMeshoptCompression, KHRMeshQuantization, EXTTextureWebP])
  .registerDependencies({ "meshopt.decoder": MeshoptDecoder });
const doc = await io.read(a.glb);
const { data: rgb, info } = await sharp(a.texture).removeAlpha().raw().toBuffer({ resolveWithObject: true });
const W = info.width, H = info.height, N = W * H;
const pos = new Float32Array(N * 3);
const cov = new Uint8Array(N); // head texels
const any = new Uint8Array(N); // texels used by any triangle (all have a 3D position in pos)
const slivers = []; // triangles too small in UV to own a texel centre: { box, p }
let tris = 0;
for (const node of doc.getRoot().listNodes()) {
  const mesh = node.getMesh();
  if (!mesh) continue;
  const m = node.getWorldMatrix();
  for (const p of mesh.listPrimitives()) {
    const P = p.getAttribute("POSITION"), U = p.getAttribute("TEXCOORD_0"), idx = p.getIndices()?.getArray();
    if (!P || !U || !idx) continue;
    const wp = (i) => { const v = P.getElement(i, [0, 0, 0]); return [m[0] * v[0] + m[4] * v[1] + m[8] * v[2] + m[12], m[1] * v[0] + m[5] * v[1] + m[9] * v[2] + m[13], m[2] * v[0] + m[6] * v[1] + m[10] * v[2] + m[14]]; };
    for (let k = 0; k < idx.length; k += 3) {
      const A = wp(idx[k]), B = wp(idx[k + 1]), C = wp(idx[k + 2]);
      const cx = (A[0] + B[0] + C[0]) / 3 - headC[0], cy = (A[1] + B[1] + C[1]) / 3 - headC[1], cz = (A[2] + B[2] + C[2]) / 3 - headC[2];
      const head = cx * cx + cy * cy + cz * cz <= headR * headR;
      if (head) tris++;
      const [ua, ub, uc] = [idx[k], idx[k + 1], idx[k + 2]].map((i) => { const t = U.getElement(i, [0, 0]); return [t[0] * W, t[1] * H]; });
      const x0 = Math.max(0, Math.floor(Math.min(ua[0], ub[0], uc[0]))), x1 = Math.min(W - 1, Math.ceil(Math.max(ua[0], ub[0], uc[0])));
      const y0 = Math.max(0, Math.floor(Math.min(ua[1], ub[1], uc[1]))), y1 = Math.min(H - 1, Math.ceil(Math.max(ua[1], ub[1], uc[1])));
      const det = (ub[1] - uc[1]) * (ua[0] - uc[0]) + (uc[0] - ub[0]) * (ua[1] - uc[1]);
      const centroid = [0, 1, 2].map((c) => (A[c] + B[c] + C[c]) / 3);
      let hits = 0;
      if (Math.abs(det) < 1e-9) { slivers.push({ box: [x0, y0, x1, y1], p: centroid }); continue; }
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        const px = x + 0.5, py = y + 0.5;
        const l1 = ((ub[1] - uc[1]) * (px - uc[0]) + (uc[0] - ub[0]) * (py - uc[1])) / det;
        const l2 = ((uc[1] - ua[1]) * (px - uc[0]) + (ua[0] - uc[0]) * (py - uc[1])) / det;
        const l3 = 1 - l1 - l2;
        if (l1 < -1e-4 || l2 < -1e-4 || l3 < -1e-4) continue;
        const i = y * W + x;
        any[i] = 1; hits++;
        if (head) cov[i] = 1;
        for (let c = 0; c < 3; c++) pos[i * 3 + c] = l1 * A[c] + l2 * B[c] + l3 * C[c];
      }
      if (!hits) slivers.push({ box: [x0, y0, x1, y1], p: centroid });
    }
  }
}
// Grow coverage by 2 px so texels at island edges (sampled by texture filtering) are included.
for (let pass = 0; pass < 2; pass++) {
  const add = [];
  for (let i = 0; i < N; i++) {
    if (cov[i] || any[i]) continue;
    const x = i % W;
    for (const k of [x > 0 ? i - 1 : -1, x < W - 1 ? i + 1 : -1, i - W, i + W]) {
      if (k >= 0 && k < N && cov[k] === 1) { add.push([i, k]); break; }
    }
  }
  for (const [i, k] of add) { cov[i] = 2; pos.set(pos.subarray(k * 3, k * 3 + 3), i * 3); }
  for (const [i] of add) cov[i] = 1;
}

const ramp = (v, lo, hi) => Math.min(1, Math.max(0, (v - lo) / (hi - lo)));

// Eyes: find each eye from its whites (bright, unsaturated texels at eye height beside the
// nose). The eye itself (eyeball, lids, lashes) is protected; the ring of skin around it —
// where AI textures put grey/brown smudges that fail the colour test — is corrected anyway.
const eyes = [];
for (const side of [-1, 1]) {
  let sx = 0, sy = 0, sz = 0, n = 0;
  for (let i = 0; i < N; i++) {
    if (!cov[i]) continue;
    const x = (pos[i * 3] - nose[0]) * side, y = pos[i * 3 + 1] - nose[1], z = pos[i * 3 + 2] - nose[2];
    if (x < 0.012 || x > 0.055 || y < 0.02 || y > 0.06 || z < -0.06) continue;
    const r = rgb[i * 3], g = rgb[i * 3 + 1], b = rgb[i * 3 + 2], v = Math.max(r, g, b);
    if (v < 140 || (v - Math.min(r, g, b)) / v > 0.16) continue;
    sx += pos[i * 3]; sy += pos[i * 3 + 1]; sz += pos[i * 3 + 2]; n++;
  }
  if (n >= 20) eyes.push([sx / n, sy / n, sz / n]);
}
const eyeRX = 0.017, eyeRY = 0.0085; // eye opening incl. lashes (half-width, half-height)
const eyeDist = (p) => {
  let e = Infinity;
  for (const [ex, ey, ez] of eyes) if (p[2] > ez - 0.03) e = Math.min(e, Math.hypot((p[0] - ex) / eyeRX, (p[1] - ey) / eyeRY));
  return e;
};
// Optional: replace one eye with the mirror image of the other. AI textures sometimes paint
// one eye wrongly (e.g. a pale, hollow-looking iris); --mirror-eye +x|-x picks the eye to
// replace by its side (+x = screen right when the model faces the camera).
let mirrored = 0;
const mirrorW = new Uint8Array(N);
if (a["mirror-eye"]) {
  if (eyes.length !== 2) throw new Error("--mirror-eye: could not find both eyes");
  const dst = a["mirror-eye"] === "+x" ? (eyes[0][0] > eyes[1][0] ? 0 : 1) : (eyes[0][0] < eyes[1][0] ? 0 : 1);
  const eS = eyes[1 - dst], eD = eyes[dst];
  const mx = (eS[0] + eD[0]) / 2, dy = Number(a["mirror-dy"]); // mirror plane x; optional vertical offset
  const cD = [2 * mx - eS[0], eS[1] + dy]; // where the replaced eye goes (the bad eye's own centre is unreliable)
  // Frontal 2D colour grid of the good eye (front-most texel per cell).
  const cell = 0.0003, R = 1.7;
  const gx0 = eS[0] - R * eyeRX, gy0 = eS[1] - R * eyeRY;
  const GW = Math.ceil((2 * R * eyeRX) / cell) + 1, GH = Math.ceil((2 * R * eyeRY) / cell) + 1;
  const gcol = new Float32Array(GW * GH * 3), gz = new Float32Array(GW * GH).fill(-Infinity);
  for (let i = 0; i < N; i++) {
    if (!cov[i] || pos[i * 3 + 2] < eS[2] - 0.02) continue;
    const cx = Math.floor((pos[i * 3] - gx0) / cell), cy = Math.floor((pos[i * 3 + 1] - gy0) / cell);
    if (cx < 0 || cy < 0 || cx >= GW || cy >= GH) continue;
    const g = cy * GW + cx;
    if (pos[i * 3 + 2] <= gz[g]) continue;
    gz[g] = pos[i * 3 + 2];
    for (let c = 0; c < 3; c++) gcol[g * 3 + c] = rgb[i * 3 + c];
  }
  for (let pass = 0; pass < 4; pass++) { // fill small holes from neighbours
    const fill = [];
    for (let g = 0; g < GW * GH; g++) {
      if (gz[g] > -Infinity) continue;
      const x = g % GW, nb = [x > 0 ? g - 1 : -1, x < GW - 1 ? g + 1 : -1, g - GW, g + GW].filter((k) => k >= 0 && k < GW * GH && gz[k] > -Infinity);
      if (nb.length) fill.push([g, nb]);
    }
    for (const [g, nb] of fill) { for (let c = 0; c < 3; c++) gcol[g * 3 + c] = nb.reduce((s, k) => s + gcol[k * 3 + c], 0) / nb.length; gz[g] = 0; }
  }
  const inner = Number(a["mirror-radius"]), outer = inner + 0.3;
  for (let i = 0; i < N; i++) {
    if (!cov[i] || pos[i * 3 + 2] < eD[2] - 0.02) continue;
    const px = pos[i * 3], py = pos[i * 3 + 1];
    const e = Math.hypot((px - cD[0]) / eyeRX, (py - cD[1]) / eyeRY);
    if (e >= outer) continue;
    const qx = 2 * mx - px, qy = py - dy;
    const cx = Math.floor((qx - gx0) / cell), cy = Math.floor((qy - gy0) / cell);
    if (cx < 0 || cy < 0 || cx >= GW || cy >= GH || gz[cy * GW + cx] === -Infinity) continue;
    const w = 1 - ramp(e, inner, outer), g = cy * GW + cx;
    for (let c = 0; c < 3; c++) rgb[i * 3 + c] = Math.round(rgb[i * 3 + c] * (1 - w) + gcol[g * 3 + c] * w);
    mirrorW[i] = Math.round(w * 255); mirrored++;
  }
  eyes[dst] = [cD[0], cD[1], eD[2]];
}

// ---------- 2. skin colour model ----------
// Log-chroma (r/g, b/g) separates skin from blonde/brown hair, lips, eye whites and brows
// regardless of shading; value is handled separately so darker blotches still count as skin.
const lr = (i) => Math.log((rgb[i * 3] + 4) / (rgb[i * 3 + 1] + 4));
const lb = (i) => Math.log((rgb[i * 3 + 2] + 4) / (rgb[i * 3 + 1] + 4));
const val = (i) => Math.max(rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2]) / 255;
const median = (arr) => { const s = Float64Array.from(arr).sort(); return s[s.length >> 1]; };
// Reference: cheeks and forehead (beside/above the nose, on the face surface).
const ref = { lr: [], lb: [], v: [] };
for (let i = 0; i < N; i++) {
  if (!cov[i]) continue;
  const x = pos[i * 3] - nose[0], y = pos[i * 3 + 1] - nose[1], z = pos[i * 3 + 2] - nose[2];
  const cheek = Math.abs(Math.abs(x) - 0.035) < 0.012 && Math.abs(y + 0.005) < 0.012 && z > -0.05;
  const brow = Math.abs(x) < 0.02 && Math.abs(y - 0.075) < 0.012 && z > -0.05;
  if (cheek || brow) { ref.lr.push(lr(i)); ref.lb.push(lb(i)); ref.v.push(val(i)); }
}
if (ref.v.length < 50) throw new Error("could not sample skin near --nose; check the coordinates");
const r0 = median(ref.lr), b0 = median(ref.lb), v0 = median(ref.v);
// Chroma tolerance from the spread of the reference (robust MAD), with sensible floors.
const mad = (arr, c) => median(arr.map((v) => Math.abs(v - c))) * 1.4826;
const sr = Math.max(0.05, 2.2 * mad(ref.lr, r0)), sb = Math.max(0.07, 2.2 * mad(ref.lb, b0));
const chromaW = (i, k) => { const d = ((lr(i) - r0) / (sr * k)) ** 2 + ((lb(i) - b0) / (sb * k)) ** 2; return Math.exp(-0.5 * d); };
// Splat weight: confidently skin (strict). Blend weight: what gets corrected (looser, so
// dark smudges — darker, slightly greyer skin — are included; lashes/brows are too dark).
const splatW = new Float32Array(N), blendW = new Float32Array(N);
for (let i = 0; i < N; i++) {
  if (!cov[i]) continue;
  const v = val(i) / v0;
  splatW[i] = chromaW(i, 1) * ramp(v, 0.75, 0.9) * (v < 1.25 ? 1 : 0);
  blendW[i] = chromaW(i, 1.8) * ramp(v, 0.38, 0.55);
}

if (eyes.length) for (let i = 0; i < N; i++) {
  if (!cov[i]) continue;
  let e = Infinity;
  for (const [ex, ey, ez] of eyes) {
    if (pos[i * 3 + 2] < ez - 0.03) continue; // not the back of the head
    e = Math.min(e, Math.hypot((pos[i * 3] - ex) / eyeRX, (pos[i * 3 + 1] - ey) / eyeRY));
  }
  if (e < 1) { blendW[i] = 0; splatW[i] = 0; continue; }
  if (e < 2.4) {
    const ring = ramp(e, 1, 1.35); // soft start just outside the lashes
    const v = val(i) / v0;
    blendW[i] = Math.max(blendW[i], ring * chromaW(i, 3.5) * ramp(v, 0.2, 0.35));
    splatW[i] *= ring; // don't sample the lids for the reference tone
  }
}

// ---------- 3. smooth skin colour on the surface (3D grid splat → gaussian → gather) ----------
const cell = Math.max(0.0015, sigma / 4);
let mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
for (let i = 0; i < N; i++) if (cov[i]) for (let c = 0; c < 3; c++) { mn[c] = Math.min(mn[c], pos[i * 3 + c]); mx[c] = Math.max(mx[c], pos[i * 3 + c]); }
const pad = Math.ceil((3 * sigma) / cell) + 1;
mn = mn.map((v) => v - pad * cell);
const [GX, GY, GZ] = [0, 1, 2].map((c) => Math.ceil((mx[c] - mn[c]) / cell) + pad + 2);
const G = GX * GY * GZ;
const grid = [new Float32Array(G), new Float32Array(G), new Float32Array(G), new Float32Array(G)];
const gi = (i) => {
  const x = Math.round((pos[i * 3] - mn[0]) / cell), y = Math.round((pos[i * 3 + 1] - mn[1]) / cell), z = Math.round((pos[i * 3 + 2] - mn[2]) / cell);
  return (z * GY + y) * GX + x;
};
for (let i = 0; i < N; i++) {
  const w = splatW[i];
  if (!cov[i] || w < 0.02) continue;
  const g = gi(i);
  for (let c = 0; c < 3; c++) grid[c][g] += w * rgb[i * 3 + c];
  grid[3][g] += w;
}
const sc = sigma / cell, kr = Math.ceil(3 * sc);
const kern = Float32Array.from({ length: 2 * kr + 1 }, (_, k) => Math.exp(-0.5 * ((k - kr) / sc) ** 2));
const blurAxis = (src, stride, len, outer) => {
  const dst = new Float32Array(G);
  for (const base of outer) for (let t = 0; t < len; t++) {
    let s = 0;
    const lo = Math.max(0, t - kr), hi = Math.min(len - 1, t + kr);
    for (let u = lo; u <= hi; u++) s += src[base + u * stride] * kern[u - t + kr];
    dst[base + t * stride] = s;
  }
  return dst;
};
const basesX = [], basesY = [], basesZ = [];
for (let z = 0; z < GZ; z++) for (let y = 0; y < GY; y++) basesX.push((z * GY + y) * GX);
for (let z = 0; z < GZ; z++) for (let x = 0; x < GX; x++) basesY.push(z * GY * GX + x);
for (let y = 0; y < GY; y++) for (let x = 0; x < GX; x++) basesZ.push(y * GX + x);
for (let c = 0; c < 4; c++) grid[c] = blurAxis(blurAxis(blurAxis(grid[c], 1, GX, basesX), GX, GY, basesY), GX * GY, GZ, basesZ);

// ---------- 4. detail layer: small UV-space high-pass (coverage-normalized) ----------
const detailSigma = Math.max(1, W / 1400);
const blurUV = async (buf, ch) => sharp(Buffer.from(buf), { raw: { width: W, height: H, channels: ch } }).blur(detailSigma).raw().toBuffer();
const covRGB = new Uint8Array(N * 3), cov255 = new Uint8Array(N);
for (let i = 0; i < N; i++) if (cov[i]) { cov255[i] = 255; for (let c = 0; c < 3; c++) covRGB[i * 3 + c] = rgb[i * 3 + c]; }
const [lowRGB, lowCov] = await Promise.all([blurUV(covRGB, 3), sharp(Buffer.from(cov255), { raw: { width: W, height: H, channels: 1 } }).blur(detailSigma).extractChannel(0).raw().toBuffer()]);

// Feather the blend mask a little so corrected and kept texels meet softly.
const blendBuf = await sharp(Buffer.from(blendW.map((v) => Math.round(v * 255))), { raw: { width: W, height: H, channels: 1 } })
  .blur(Math.max(0.8, W / 2048)).extractChannel(0).raw().toBuffer();

const out = Buffer.from(rgb);
let changed = 0;
for (let i = 0; i < N; i++) {
  if (!cov[i]) continue;
  const b = Math.min(blendW[i], blendBuf[i] / 255) * strength;
  if (b < 0.01) continue;
  const g = gi(i), den = grid[3][g];
  if (den < 1e-3) continue;
  for (let c = 0; c < 3; c++) {
    const smooth = grid[c][g] / den;
    const low = lowCov[i] > 8 ? (lowRGB[i * 3 + c] * 255) / lowCov[i] : rgb[i * 3 + c];
    const ratio = Math.min(1.35, Math.max(0.7, (rgb[i * 3 + c] + 2) / (low + 2)));
    const v = smooth * ratio ** detailK;
    out[i * 3 + c] = Math.max(0, Math.min(255, Math.round(rgb[i * 3 + c] * (1 - b) + v * b)));
  }
  changed++;
}
// Edge padding: texels no triangle uses get the colour of the nearest used texel, so texture
// filtering and mipmaps at UV seams don't pull in stray atlas colours (grey/blue specks).
const padEdges = (buf, w, h, used, passes, allowed = null) => {
  let mask = used.slice();
  for (let pass = 0; pass < passes; pass++) {
    const next = mask.slice();
    for (let i = 0; i < w * h; i++) {
      if (mask[i] || (allowed && !allowed[i])) continue;
      const x = i % w;
      let n = 0, s0 = 0, s1 = 0, s2 = 0;
      for (const k of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) {
        if (k < 0 || k >= w * h || !mask[k]) continue;
        s0 += buf[k * 3]; s1 += buf[k * 3 + 1]; s2 += buf[k * 3 + 2]; n++;
      }
      if (!n) continue;
      buf[i * 3] = Math.round(s0 / n); buf[i * 3 + 1] = Math.round(s1 / n); buf[i * 3 + 2] = Math.round(s2 / n);
      next[i] = 1;
    }
    mask = next;
  }
};
const padPasses = Math.max(4, Math.round(W / 256));
const erode = (mask, w, h, r) => {
  let m = mask;
  for (let t = 0; t < r; t++) {
    const n = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) {
      if (!m[i]) continue;
      const x = i % w;
      n[i] = x > 0 && x < w - 1 && i >= w && i < w * h - w && m[i - 1] && m[i + 1] && m[i - w] && m[i + w] ? 1 : 0;
    }
    m = n;
  }
  return m;
};
// Sliver repair: AI atlases contain thousands of tiny islands and sub-texel triangles whose
// texels hold stray colours (they render as blue/grey/white specks). Recolour them from the
// surrounding surface in 3D, using a sparse colour field built from texels of large islands.
let sliverTexels = 0, strays = 0;
const repaired = new Uint8Array(N); // texels recoloured here (their normals are reset to flat)
{
  const lab = new Int32Array(N), area = [0], st = [];
  for (let i = 0; i < N; i++) {
    if (!any[i] || lab[i]) continue;
    const id = area.length; area.push(0); lab[i] = id; st.push(i);
    while (st.length) {
      const j = st.pop(), x = j % W; area[id]++;
      for (const k of [x > 0 ? j - 1 : -1, x < W - 1 ? j + 1 : -1, j - W, j + W]) if (k >= 0 && k < N && any[k] && !lab[k]) { lab[k] = id; st.push(k); }
    }
  }
  const minArea = Math.round((W * H) / 65536); // 64 texels at 2048²
  const small = (i) => area[lab[i]] < minArea;
  // Mid-size islands (e.g. the thin strips AI atlases pack along the edges) are often baked
  // with colours from the wrong place: they don't feed the field and are checked against it.
  const trusted = (i) => area[lab[i]] >= minArea * 16;
  const inner1 = erode(any, W, H, 1);
  const cell3 = 0.004, key = (x, y, z) => `${x},${y},${z}`, field = new Map();
  for (let i = 0; i < N; i++) {
    if (!inner1[i] || !trusted(i)) continue;
    // Around the face, keep eyes/lashes and dark lines out of the field so repaired texels
    // near them come out skin-toned, not as dark smudges.
    if (cov[i] && (val(i) / v0 < 0.5 || eyeDist(pos.subarray(i * 3, i * 3 + 3)) < 1.8)) continue;
    const kx = Math.floor(pos[i * 3] / cell3), ky = Math.floor(pos[i * 3 + 1] / cell3), kz = Math.floor(pos[i * 3 + 2] / cell3);
    const k = key(kx, ky, kz);
    let e = field.get(k);
    if (!e) field.set(k, (e = [0, 0, 0, 0]));
    e[0] += out[i * 3]; e[1] += out[i * 3 + 1]; e[2] += out[i * 3 + 2]; e[3]++;
  }
  // Gaussian-weighted field colour around p; widens the search (up to ~2.4 cm) where the
  // nearby surface is made only of small islands.
  const lookup = (p) => {
    const fx = p[0] / cell3 - 0.5, fy = p[1] / cell3 - 0.5, fz = p[2] / cell3 - 0.5;
    const bx = Math.floor(fx), by = Math.floor(fy), bz = Math.floor(fz);
    for (const R of [1, 3, 6]) {
      const s2 = Math.max(1, (R / 2) ** 2);
      let r = 0, g = 0, b = 0, w = 0;
      for (let dz = -R; dz <= R + 1; dz++) for (let dy = -R; dy <= R + 1; dy++) for (let dx = -R; dx <= R + 1; dx++) {
        const e = field.get(key(bx + dx, by + dy, bz + dz));
        if (!e) continue;
        const d2 = (bx + dx - fx) ** 2 + (by + dy - fy) ** 2 + (bz + dz - fz) ** 2;
        const k = Math.exp(-d2 / s2) / e[3];
        r += e[0] * k; g += e[1] * k; b += e[2] * k; w += e[3] * k;
      }
      if (w > 0) return [r / w, g / w, b / w];
    }
    return null;
  };
  const paint = (i, p) => {
    const c = lookup(p);
    if (!c) return;
    for (let k = 0; k < 3; k++) out[i * 3 + k] = Math.round(c[k]);
    repaired[i] = 1; sliverTexels++;
  };
  for (let i = 0; i < N; i++) if (any[i] && small(i)) paint(i, pos.subarray(i * 3, i * 3 + 3));
  // Sub-texel triangles sample the texels around them: give those (unused ones only) the
  // surface colour too. They are kept by the final padding but never bridge islands.
  // Texels that disagree with the surface around them in 3D take the surface colour:
  //  - in suspect (mid-size) islands: any large colour difference;
  //  - in trusted islands: only much bluer than a warm surround (stray bake specks).
  // Eyes are excluded (their whites/iris legitimately differ from the skin around them).
  for (let i = 0; i < N; i++) {
    if (!any[i] || repaired[i]) continue;
    const p = pos.subarray(i * 3, i * 3 + 3);
    if (eyeDist(p) < 1.4) continue;
    const c = lookup(p);
    if (!c) continue;
    let bad;
    if (!trusted(i)) bad = Math.max(...[0, 1, 2].map((k) => Math.abs(out[i * 3 + k] - c[k]))) > Number(a["suspect-threshold"]);
    else bad = c[2] - c[0] < -35 && (out[i * 3 + 2] - out[i * 3]) - (c[2] - c[0]) > 60;
    if (bad) { for (let k = 0; k < 3; k++) out[i * 3 + k] = Math.round(c[k]); repaired[i] = 1; strays++; }
  }
  for (const { box: [x0, y0, x1, y1], p } of slivers) {
    for (let y = Math.max(0, y0 - 1); y <= Math.min(H - 1, y1 + 1); y++) for (let x = Math.max(0, x0 - 1); x <= Math.min(W - 1, x1 + 1); x++) {
      const i = y * W + x;
      if (any[i]) continue; // used texels are handled per texel (own 3D position) above
      paint(i, p);
    }
  }
}
// Around the eyes the general skin colour is too light for repaired texels (they show as pale
// flakes on the lids): recolour them from their immediate, non-repaired 3D surroundings.
let eyeFlakes = 0;
if (eyes.length) {
  const cellE = 0.0015, local = new Map(), k3 = (p) => p.map((v) => Math.floor(v / cellE));
  for (let i = 0; i < N; i++) {
    if (!cov[i] || repaired[i]) continue;
    const p = pos.subarray(i * 3, i * 3 + 3);
    if (eyeDist(p) > 3.2) continue;
    const k = k3(p).join(",");
    let e = local.get(k);
    if (!e) local.set(k, (e = [0, 0, 0, 0]));
    for (let c = 0; c < 3; c++) e[c] += out[i * 3 + c];
    e[3]++;
  }
  for (let i = 0; i < N; i++) {
    if (!cov[i] || !repaired[i]) continue;
    const p = pos.subarray(i * 3, i * 3 + 3);
    if (eyeDist(p) > 2.8) continue;
    const b = k3(p);
    for (const R of [1, 2, 3]) {
      const sum = [0, 0, 0, 0];
      for (let dz = -R; dz <= R; dz++) for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) {
        const e = local.get(`${b[0] + dx},${b[1] + dy},${b[2] + dz}`);
        if (e) for (let c = 0; c < 4; c++) sum[c] += e[c];
      }
      if (sum[3] >= 4) { for (let c = 0; c < 3; c++) out[i * 3 + c] = Math.round(sum[c] / sum[3]); eyeFlakes++; break; }
    }
  }
}
// Eye-zone despeckle: AI textures leave small off-colour chips around the eyes. In the ring
// outside the lash line, replace texels that are far from the median of their 3D neighbourhood.
let eyeChips = 0;
if (eyes.length) {
  const cellE = 0.0015, cells = new Map(), k3 = (p) => p.map((v) => Math.floor(v / cellE));
  for (let i = 0; i < N; i++) {
    if (!cov[i]) continue;
    const p = pos.subarray(i * 3, i * 3 + 3);
    if (eyeDist(p) > 3.2) continue;
    const k = k3(p).join(",");
    let e = cells.get(k);
    if (!e) cells.set(k, (e = []));
    e.push(out[i * 3], out[i * 3 + 1], out[i * 3 + 2]);
  }
  const src = Buffer.from(out);
  const med = (v) => { v.sort((p, q) => p - q); return v[v.length >> 1]; };
  for (let i = 0; i < N; i++) {
    if (!cov[i]) continue;
    const p = pos.subarray(i * 3, i * 3 + 3), e = eyeDist(p);
    if (e < 1.15 || e > 2.8) continue;
    const b = k3(p), r = [], g = [], bl = [];
    for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const c = cells.get(`${b[0] + dx},${b[1] + dy},${b[2] + dz}`);
      if (c) for (let j = 0; j < c.length; j += 3) { r.push(c[j]); g.push(c[j + 1]); bl.push(c[j + 2]); }
    }
    if (r.length < 12) continue;
    const m = [med(r), med(g), med(bl)];
    if (Math.max(...[0, 1, 2].map((c) => Math.abs(src[i * 3 + c] - m[c]))) > 40) {
      for (let c = 0; c < 3; c++) out[i * 3 + c] = m[c];
      eyeChips++;
    }
  }
}
const keep = Uint8Array.from(any, (v, i) => v | repaired[i]);
// Despeckle: AI bakes leave single cool (blue/grey/white) texels in warm skin and hair, which
// show as specks. Replace texels much bluer than the median of their used neighbours;
// genuinely cool areas (eyes, denim) have cool neighbours and are left alone.
let specks = 0;
{
  const R = 3, src = Buffer.from(out), cr = [], cg = [], cb = [];
  const med = (v) => { v.sort((p, q) => p - q); return v[v.length >> 1]; };
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x;
    if (!any[i] || repaired[i]) continue;
    cr.length = cg.length = cb.length = 0;
    for (let dy = -R; dy <= R; dy++) {
      const yy = y + dy;
      if (yy < 0 || yy >= H) continue;
      for (let dx = -R; dx <= R; dx++) {
        const xx = x + dx, k = yy * W + xx;
        if (xx < 0 || xx >= W || !any[k]) continue;
        cr.push(src[k * 3]); cg.push(src[k * 3 + 1]); cb.push(src[k * 3 + 2]);
      }
    }
    if (cr.length < 12) continue;
    const mr = med(cr), mg = med(cg), mb = med(cb);
    const shift = (src[i * 3 + 2] - src[i * 3]) - (mb - mr);
    if (shift > Number(a["speck-threshold"]) && mb <= mr) { out[i * 3] = mr; out[i * 3 + 1] = mg; out[i * 3 + 2] = mb; specks++; }
  }
}
padEdges(out, W, H, keep, padPasses);
await sharp(out, { raw: { width: W, height: H, channels: 3 } }).png().toFile(a.out);

if (a.weights) {
  // R = skin blend (corrected), G = repaired (atlas fixes), B = mirrored eye
  const wimg = Buffer.alloc(N * 3);
  for (let i = 0; i < N; i++) { wimg[i * 3] = Math.round(blendW[i] * 255); wimg[i * 3 + 1] = repaired[i] ? 255 : 0; wimg[i * 3 + 2] = mirrorW[i]; }
  await sharp(wimg, { raw: { width: W, height: H, channels: 3 } }).png().toFile(a.weights);
}

// ---------- 5. optional: flatten the normal map over corrected skin ----------
if (a.normal && a["normal-out"]) {
  const { data: nrm, info: ni } = await sharp(a.normal).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const nb = await sharp(blendBuf, { raw: { width: W, height: H, channels: 1 } }).resize(ni.width, ni.height).extractChannel(0).raw().toBuffer();
  // Also flatten around the eyes: baked lid creases belong to the painted eye (and to the
  // old position of a mirrored eye), and read as dark smears on the smooth lids.
  const eyeMask = Buffer.alloc(N);
  if (eyes.length) for (let i = 0; i < N; i++) if (cov[i]) eyeMask[i] = Math.round((1 - ramp(eyeDist(pos.subarray(i * 3, i * 3 + 3)), 2.0, 2.5)) * 255);
  const em = await sharp(eyeMask, { raw: { width: W, height: H, channels: 1 } }).resize(ni.width, ni.height).extractChannel(0).raw().toBuffer();
  const flat = [128, 128, 255], k = Number(a["normal-flatten"]);
  const no = Buffer.from(nrm);
  for (let i = 0; i < ni.width * ni.height; i++) {
    const t = Math.max((nb[i] / 255) * k, em[i] / 255);
    if (t <= 0) continue;
    for (let c = 0; c < 3; c++) no[i * 3 + c] = Math.round(nrm[i * 3 + c] * (1 - t) + flat[c] * t);
  }
  if (ni.width === W && ni.height === H) {
    for (let i = 0; i < N; i++) if (repaired[i]) { no[i * 3] = 128; no[i * 3 + 1] = 128; no[i * 3 + 2] = 255; }
    padEdges(no, W, H, keep, padPasses);
  }
  await sharp(no, { raw: { width: ni.width, height: ni.height, channels: 3 } }).png().toFile(a["normal-out"]);
}
console.log(JSON.stringify({ headTriangles: tris, mirrored, eyes: eyes.map((e) => e.map((v, c) => +((v - nose[c]) * 100).toFixed(1))), skinRef: { lr: +r0.toFixed(3), lb: +b0.toFixed(3), v: +v0.toFixed(2), sr: +sr.toFixed(3), sb: +sb.toFixed(3) }, grid: [GX, GY, GZ], texelsChanged: changed, specks, slivers: slivers.length, sliverTexels, strays, eyeFlakes, eyeChips }));
