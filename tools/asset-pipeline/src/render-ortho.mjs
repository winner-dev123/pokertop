// Orthographic textured render of a GLB (front + side, 10 cm grid) for landmark detection and visual checks.
// argv: <glb> <out.png>. Env: FACE=x,y → 0.26 m face close-up at 1600 px/m (else full body 400 px/m, x −0.6..0.6, y 0..1.8);
// FRONT=1 front view only; NOGRID=1 no grid; MORPH=name:weight,… apply morph targets (e.g. MORPH=jawOpen:0.8).
import { NodeIO } from "@gltf-transform/core";
import { EXTMeshoptCompression, EXTTextureWebP, KHRMeshQuantization } from "@gltf-transform/extensions";
import { MeshoptDecoder } from "meshoptimizer";
import sharp from "sharp";
await MeshoptDecoder.ready;
const io = new NodeIO().registerExtensions([EXTMeshoptCompression, KHRMeshQuantization, EXTTextureWebP]).registerDependencies({ "meshopt.decoder": MeshoptDecoder });
const [glb, out] = process.argv.slice(2);
const doc = await io.read(glb);
const mats = doc.getRoot().listMaterials();
const FACE = process.env.FACE?.split(',').map(Number);
const TS = FACE ? 4096 : 1024;
const PX = FACE ? 1600 : 400; // px per metre
const X0 = FACE ? FACE[0] - 0.13 : -0.6, X1 = FACE ? FACE[0] + 0.13 : 0.6, Y0 = FACE ? FACE[1] - 0.13 : 0, Y1 = FACE ? FACE[1] + 0.13 : 1.8, Z0 = -0.6, Z1 = 0.6;
// One texture per material (characters may have several: body, hair, accessories).
const texOf = new Map();
for (const m of mats) { const t = m.getBaseColorTexture(); if (t) texOf.set(m, await sharp(t.getImage()).removeAlpha().resize(TS, TS).raw().toBuffer()); }
const W = Math.round((X1 - X0) * PX), H = Math.round((Y1 - Y0) * PX), WS = Math.round((Z1 - Z0) * PX);
const tris = [];
const MORPHS = (process.env.MORPH ?? "").split(",").filter(Boolean).map((m) => m.split(":"));
const mat4mul = (a, b) => { const o = new Array(16).fill(0); for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) for (let k = 0; k < 4; k++) o[j * 4 + i] += a[k * 4 + i] * b[j * 4 + k]; return o; };
for (const node of doc.getRoot().listNodes()) { const mesh = node.getMesh(); if (!mesh) continue; let m = node.getWorldMatrix();
  const skin = node.getSkin(); if (skin) { const ibm = skin.getInverseBindMatrices().getElement(0, new Array(16)); m = mat4mul(skin.listJoints()[0].getWorldMatrix(), ibm); }
  const tis = MORPHS.map(([n, w]) => [(mesh.getExtras().targetNames ?? []).indexOf(n), +w]).filter(([i]) => i >= 0);
  for (const p of mesh.listPrimitives()) { const P = p.getAttribute("POSITION"), U = p.getAttribute("TEXCOORD_0"), idx = p.getIndices().getArray(); const v = [0,0,0], u = [0,0];
    const wp = [], uv = []; const Ds = tis.map(([i, w]) => [p.listTargets()[i].getAttribute("POSITION"), w]); const dd = [0,0,0];
    const ptex = texOf.get(p.getMaterial()); const solid = !U || !ptex; const col = p.getMaterial()?.getBaseColorFactor() ?? [0.7, 0.7, 0.7, 1];
    for (let i = 0; i < P.getCount(); i++) { P.getElement(i, v); for (const [D, w] of Ds) { D.getElement(i, dd); for (let c = 0; c < 3; c++) v[c] += dd[c] * w; } wp.push([m[0]*v[0]+m[4]*v[1]+m[8]*v[2]+m[12], m[1]*v[0]+m[5]*v[1]+m[9]*v[2]+m[13], m[2]*v[0]+m[6]*v[1]+m[10]*v[2]+m[14]]); if (U) U.getElement(i, u); uv.push(solid ? [-1 - col[0], col[1], col[2]] : [u[0], u[1]]); }
    for (let k = 0; k < idx.length; k += 3) tris.push([wp[idx[k]], wp[idx[k+1]], wp[idx[k+2]], uv[idx[k]], uv[idx[k+1]], uv[idx[k+2]], ptex]);
  } }
function render(view) { // view: 'front' (x,y; depth +z towards viewer) or 'side' (z,y; viewer at +x looking -x, image right = -z... use image x = z)
  const w = view === "front" ? W : WS; const img = Buffer.alloc(w * H * 3, 25), zb = new Float32Array(w * H).fill(-Infinity);
  for (const [a, b, c, ua, ub, uc, tex] of tris) {
    const proj = (q) => view === "front" ? [(q[0] - X0) * PX, (Y1 - q[1]) * PX, q[2]] : [(q[2] - Z0) * PX, (Y1 - q[1]) * PX, q[0]];
    const A = proj(a), B = proj(b), C = proj(c);
    const n = [(b[1]-a[1])*(c[2]-a[2])-(b[2]-a[2])*(c[1]-a[1]), (b[2]-a[2])*(c[0]-a[0])-(b[0]-a[0])*(c[2]-a[2]), (b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0])];
    const nl = Math.hypot(...n) || 1; const shade = 0.55 + 0.45 * Math.abs((view === "front" ? n[2] : n[0]) / nl);
    const det = (B[1]-C[1])*(A[0]-C[0]) + (C[0]-B[0])*(A[1]-C[1]); if (Math.abs(det) < 1e-9) continue;
    for (let y = Math.max(0, Math.floor(Math.min(A[1],B[1],C[1]))); y <= Math.min(H-1, Math.ceil(Math.max(A[1],B[1],C[1]))); y++)
      for (let x = Math.max(0, Math.floor(Math.min(A[0],B[0],C[0]))); x <= Math.min(w-1, Math.ceil(Math.max(A[0],B[0],C[0]))); x++) {
        const px = x+0.5, py = y+0.5, l1 = ((B[1]-C[1])*(px-C[0])+(C[0]-B[0])*(py-C[1]))/det, l2 = ((C[1]-A[1])*(px-C[0])+(A[0]-C[0])*(py-C[1]))/det, l3 = 1-l1-l2;
        if (l1 < 0 || l2 < 0 || l3 < 0) continue; const z = l1*A[2]+l2*B[2]+l3*C[2], i = y*w+x; if (z <= zb[i]) continue; zb[i] = z;
        if (ua[0] < 0) { for (let c2 = 0; c2 < 3; c2++) img[i*3+c2] = Math.min(255, (c2 === 0 ? -1 - ua[0] : ua[c2]) * 255 * shade); continue; }
        const u = l1*ua[0]+l2*ub[0]+l3*uc[0], v = l1*ua[1]+l2*ub[1]+l3*uc[1];
        const t = (Math.min(TS-1, Math.max(0, Math.floor(v*TS)))*TS + Math.min(TS-1, Math.max(0, Math.floor(u*TS))))*3;
        for (let c2 = 0; c2 < 3; c2++) img[i*3+c2] = Math.min(255, tex[t+c2] * shade);
      } }
  if (process.env.NOGRID) return sharp(img, { raw: { width: w, height: H, channels: 3 } }).png().toBuffer();
  // grid every 10 cm, stronger every 50 cm
  for (let y = 0; y < H; y++) for (let x = 0; x < w; x++) { const gy = (Y1 - y / PX) * 100, gx = ((view === "front" ? X0 : Z0) + x / PX) * 100;
    const ly = Math.abs(gy - Math.round(gy / 10) * 10) < 0.13, lx = Math.abs(gx - Math.round(gx / 10) * 10) < 0.13;
    if (ly || lx) { const strong = (ly && Math.round(gy) % 50 === 0) || (lx && Math.round(gx) % 50 === 0); const i = (y*w+x)*3; img[i] = strong ? 255 : 120; img[i+1] = strong ? 60 : 200; img[i+2] = strong ? 60 : 255; } }
  return sharp(img, { raw: { width: w, height: H, channels: 3 } }).png().toBuffer();
}
if (process.env.FRONT) { await sharp(await render("front")).toFile(out); process.exit(0); }
const f = await render("front"), s = await render("side");
await sharp({ create: { width: W + WS + 10, height: H, channels: 3, background: "#000" } }).composite([{ input: f, left: 0, top: 0 }, { input: s, left: W + 10, top: 0 }]).png().toFile(out);
