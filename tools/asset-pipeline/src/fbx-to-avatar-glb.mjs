#!/usr/bin/env node
/**
 * FBX (e.g. Meshy AI "texture" export) → web-ready avatar GLB.
 *
 *   pnpm --filter @pokertop/asset-pipeline avatar -- --in model.fbx --out apps/web/public/avatars/<id>.glb
 *
 * Options:
 *   --triangles <n>   upper triangle budget (default 250000)
 *   --error <e>       max simplification error, relative to model size
 *                     (default 0.0004 ≈ 0.7 mm on a 1.7 m figure). This, not the
 *                     budget, is what keeps faces intact: detailed areas (eyes,
 *                     lips, nose) keep their density, flat areas get reduced.
 *   --height <m>      normalized standing height in metres (default 1.70)
 *   --color-texture <px>  base color + normal map size (default 2048). These carry
 *                     the face detail (lashes, eyelids, lips), so keep them at source size.
 *   --texture <px>    roughness/metal and emission maps (default 1024)
 *   --base-color <png>  use this base color image instead of <name>.png (e.g. an
 *                     AI-upscaled version from upscale-texture.py); same UV layout.
 *   --fix-slivers <texels²>  small triangles (below this area in the base color texture) whose
 *                     texture footprint bleeds into an unrelated part of the atlas get their
 *                     own vertices with the UV collapsed onto their own texel. Removes the
 *                     blue/grey specks AI atlases cause. Try 24.
 *   --color-format webp|jpeg  base color encoding (default webp). jpeg keeps full colour
 *                     resolution (4:4:4) — use with --fix-slivers on tightly packed atlases.
 *   --smooth-eyes <x,y,z;x,y,z>  eye centres (output metres): smooth the eyelid geometry around
 *                     them — for models sculpted with closed eyes and open eyes painted on.
 *   --normal <png>    use this normal map instead of <name>_normal.png (e.g. from smooth-skin.mjs)
 *   --sharpen <sigma> light unsharp mask on the base color (default 0.6, 0 = off).
 *                     AI textures give faces few pixels; this keeps them crisp up close.
 *   --yaw <deg>       extra rotation about Y so the model faces +Z (default 0)
 *   --head <x,y,z>    nose-tip position in the output (metres). Triangles in a
 *                     sphere around the head keep (almost) full source detail;
 *                     only the body/clothes are reduced. Strongly recommended:
 *                     faces are where reduction is most visible.
 *   --head-radius <m> radius of that sphere (default 0.16)
 *   --min-roughness <r>  roughness floor (default 0.45). AI-generated maps are
 *                     often too glossy, which makes skin look wet/plastic.
 *
 * What it does: reads the mesh with three's FBXLoader (no textures through the
 * loader), bakes the FBX transform, scales to --height with feet on y=0 and the
 * body centred, then builds a glTF with PBR maps found next to the FBX
 * (<name>.png, _normal, _roughness, _metallic, _emission), simplifies with
 * meshoptimizer, converts textures to WebP and applies EXT_meshopt_compression
 * (decoded by drei's useGLTF out of the box — no external decoder download).
 *
 * The input is treated as data only: nothing from the input folder is executed.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { Document, NodeIO } from "@gltf-transform/core";
import { EXTMeshoptCompression, EXTTextureWebP, KHRMeshQuantization } from "@gltf-transform/extensions";
import { dedup, meshopt, prune, simplifyPrimitive, textureCompress, weld } from "@gltf-transform/functions";
import { MeshoptEncoder, MeshoptSimplifier } from "meshoptimizer";
import sharp from "sharp";
import * as THREE from "three";
import { FBXLoader } from "three/examples/jsm/loaders/FBXLoader.js";

const { values: args } = parseArgs({
  options: {
    in: { type: "string" },
    out: { type: "string" },
    triangles: { type: "string", default: "250000" },
    error: { type: "string", default: "0.0004" },
    "color-texture": { type: "string", default: "2048" },
    height: { type: "string", default: "1.70" },
    texture: { type: "string", default: "1024" },
    yaw: { type: "string", default: "0" },
    head: { type: "string" },
    "head-radius": { type: "string", default: "0.16" },
    "min-roughness": { type: "string", default: "0.45" },
    sharpen: { type: "string", default: "0.6" },
    "base-color": { type: "string" },
    normal: { type: "string" },
    "fix-slivers": { type: "string" },
    "color-format": { type: "string", default: "webp" },
    "smooth-eyes": { type: "string" },
    "smooth-eyes-iterations": { type: "string", default: "40" },
  },
});
if (!args.in || !args.out) {
  console.error("usage: --in <model.fbx> --out <avatar.glb> [--triangles 250000] [--error 0.0004] [--height 1.70] [--color-texture 2048] [--texture 1024] [--yaw 0]");
  process.exit(1);
}
const targetTris = Number(args.triangles);
const targetHeight = Number(args.height);
const texSize = Number(args.texture);
const colorTexSize = Number(args["color-texture"]);
const maxError = Number(args.error);
const minRoughness = Math.round(Math.min(1, Math.max(0, Number(args["min-roughness"]))) * 255);
const headTip = args.head ? args.head.split(",").map(Number) : null;
if (headTip && (headTip.length !== 3 || headTip.some((n) => !Number.isFinite(n)))) throw new Error("--head expects x,y,z");
const headRadius = Number(args["head-radius"]);
const sharpenSigma = Number(args.sharpen);
const yaw = THREE.MathUtils.degToRad(Number(args.yaw));

// ---------------------------------------------------------------------------
// 1. Geometry via FBXLoader. Textures are attached separately below, so the
//    loader's DOM-based TextureLoader is stubbed out.
THREE.TextureLoader.prototype.load = function () {
  return new THREE.Texture();
};
const fbxBytes = readFileSync(args.in);
const root = new FBXLoader().parse(fbxBytes.buffer.slice(fbxBytes.byteOffset, fbxBytes.byteOffset + fbxBytes.byteLength), "");
root.rotation.y += yaw;
root.updateMatrixWorld(true);

const positions = [];
const normals = [];
const uvs = [];
root.traverse((o) => {
  if (!o.isMesh) return;
  if (o.isSkinnedMesh) console.warn(`note: "${o.name}" is skinned; this tool bakes the bind pose and drops the rig`);
  let g = o.geometry.clone().applyMatrix4(o.matrixWorld);
  if (g.index) g = g.toNonIndexed();
  if (!g.attributes.normal) g.computeVertexNormals();
  positions.push(g.attributes.position.array);
  normals.push(g.attributes.normal.array);
  uvs.push(g.attributes.uv ? g.attributes.uv.array : new Float32Array((g.attributes.position.count) * 2));
});
if (!positions.length) throw new Error("no meshes found in FBX");
const concat = (parts) => {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};
const pos = concat(positions);
const nrm = concat(normals);
const uv = concat(uvs);
const vertexCount = pos.length / 3;
const srcTris = vertexCount / 3;

// 2. Normalize: feet on y=0, centred on x/z, scaled to targetHeight.
const box = new THREE.Box3().setFromArray(pos);
const size = box.getSize(new THREE.Vector3());
const scale = targetHeight / size.y;
const cx = (box.min.x + box.max.x) / 2;
const cz = (box.min.z + box.max.z) / 2;
for (let i = 0; i < pos.length; i += 3) {
  pos[i] = (pos[i] - cx) * scale;
  pos[i + 1] = (pos[i + 1] - box.min.y) * scale;
  pos[i + 2] = (pos[i + 2] - cz) * scale;
}
// glTF UV origin is top-left; three's FBX UVs assume bottom-left.
for (let i = 1; i < uv.length; i += 2) uv[i] = 1 - uv[i];

// ---------------------------------------------------------------------------
// 3. glTF document. With --head, triangles are split into a head part (kept at
//    near-full detail) and the rest (simplified); both share one material.
const doc = new Document();
doc.createBuffer();
const isHead = (t) => {
  if (!headTip) return false;
  // Sphere centred behind/above the nose tip, roughly the middle of the skull.
  const cx = headTip[0], cy = headTip[1] + 0.03, cz = headTip[2] - 0.09;
  let mx = 0, my = 0, mz = 0;
  for (let k = 0; k < 3; k++) { const o = (t * 3 + k) * 3; mx += pos[o]; my += pos[o + 1]; mz += pos[o + 2]; }
  mx = mx / 3 - cx; my = my / 3 - cy; mz = mz / 3 - cz;
  return mx * mx + my * my + mz * mz < headRadius * headRadius;
};
const triCount = vertexCount / 3;
const headFlags = new Uint8Array(triCount);
for (let t = 0; t < triCount; t++) headFlags[t] = isHead(t) ? 1 : 0;
const makePrim = (flag) => {
  const tris = [];
  for (let t = 0; t < triCount; t++) if (headFlags[t] === flag) tris.push(t);
  if (!tris.length) return null;
  const P = new Float32Array(tris.length * 9), N = new Float32Array(tris.length * 9), U = new Float32Array(tris.length * 6);
  tris.forEach((t, i) => {
    P.set(pos.subarray(t * 9, t * 9 + 9), i * 9);
    N.set(nrm.subarray(t * 9, t * 9 + 9), i * 9);
    U.set(uv.subarray(t * 6, t * 6 + 6), i * 6);
  });
  const idx = new Uint32Array(tris.length * 3);
  for (let i = 0; i < idx.length; i++) idx[i] = i;
  return doc.createPrimitive()
    .setIndices(doc.createAccessor().setArray(idx))
    .setAttribute("POSITION", doc.createAccessor().setType("VEC3").setArray(P))
    .setAttribute("NORMAL", doc.createAccessor().setType("VEC3").setArray(N))
    .setAttribute("TEXCOORD_0", doc.createAccessor().setType("VEC2").setArray(U));
};
const headPrim = makePrim(1);
const bodyPrim = makePrim(0);
const headTris = headPrim ? headPrim.getIndices().getCount() / 3 : 0;
if (headTip && headTris < 1000) console.warn(`warning: only ${headTris} triangles inside --head sphere; check the coordinates`);

const stem = join(dirname(args.in), basename(args.in, ".fbx"));
const find = (suffix) => (existsSync(`${stem}${suffix}.png`) ? `${stem}${suffix}.png` : null);
const image = async (file, { sharpen = false } = {}) => {
  // Re-encode to PNG so mislabelled inputs (e.g. WebP data in a .png) are valid.
  let img = sharp(file);
  if (sharpen && sharpenSigma > 0) img = img.sharpen({ sigma: sharpenSigma, m1: 0.4, m2: 1.2 });
  return { data: await img.png().toBuffer(), mime: "image/png" };
};
const material = doc.createMaterial(basename(args.in, ".fbx")).setMetallicFactor(0).setRoughnessFactor(0.75);

const baseFile = args["base-color"] ?? find("");
if (baseFile) {
  const { data, mime } = await image(baseFile, { sharpen: true });
  material.setBaseColorTexture(doc.createTexture("baseColor").setImage(data).setMimeType(mime));
}
const normalFile = args.normal ?? find("_normal");
if (normalFile) {
  const { data, mime } = await image(normalFile);
  material.setNormalTexture(doc.createTexture("normal").setImage(data).setMimeType(mime));
}
const roughFile = find("_roughness");
const metalFile = find("_metallic");
if (roughFile || metalFile) {
  // glTF packs roughness in G and metalness in B of one texture.
  const ref = await sharp(roughFile ?? metalFile).metadata();
  const w = ref.width, h = ref.height;
  const gray = async (f, fill) => f
    ? sharp(f).resize(w, h).greyscale().extractChannel(0).raw().toBuffer()
    : Buffer.alloc(w * h, fill);
  const [g, b] = await Promise.all([gray(roughFile, 191), gray(metalFile, 0)]);
  const rgb = Buffer.alloc(w * h * 3);
  for (let i = 0; i < w * h; i++) { rgb[i * 3] = 255; rgb[i * 3 + 1] = Math.max(g[i], minRoughness); rgb[i * 3 + 2] = b[i]; }
  const data = await sharp(rgb, { raw: { width: w, height: h, channels: 3 } }).png().toBuffer();
  material.setMetallicRoughnessTexture(doc.createTexture("metallicRoughness").setImage(data).setMimeType("image/png"))
    .setMetallicFactor(metalFile ? 1 : 0).setRoughnessFactor(1);
}
const emissionFile = find("_emission");
if (emissionFile) {
  const stats = await sharp(emissionFile).stats();
  if (stats.channels.slice(0, 3).some((c) => c.max > 8)) {
    const { data, mime } = await image(emissionFile);
    material.setEmissiveTexture(doc.createTexture("emissive").setImage(data).setMimeType(mime)).setEmissiveFactor([1, 1, 1]);
  }
}
const mesh = doc.createMesh("avatar");
for (const p of [headPrim, bodyPrim]) if (p) mesh.addPrimitive(p.setMaterial(material));
const node = doc.createNode("avatar").setMesh(mesh);
doc.createScene("scene").addChild(node);
doc.getRoot().getAsset().generator = "PokerTop asset-pipeline (fbx-to-avatar-glb)";

// ---------------------------------------------------------------------------
// 4. Optimize.
await MeshoptEncoder.ready;
await MeshoptSimplifier.ready;
await doc.transform(weld());
// lockBorder keeps UV-seam vertices (and the head/body cut) in place; without it,
// seams slide and the face texture tears into mismatched patches.
if (headPrim) simplifyPrimitive(headPrim, { simplifier: MeshoptSimplifier, ratio: 0, error: 0.00006, lockBorder: true });
if (bodyPrim) {
  const bodyTris = bodyPrim.getIndices().getCount() / 3;
  const ratio = Math.min(1, Math.max(0.01, (targetTris - headTris) / bodyTris));
  simplifyPrimitive(bodyPrim, { simplifier: MeshoptSimplifier, ratio, error: maxError, lockBorder: true });
}
// Eye smoothing: some AI models are sculpted with closed eyes and the open eyes only painted
// on; the closed-lid crease then shades as a dark band under each eye. Smooth the geometry in
// an oval around each eye (Laplacian smoothing, feathered at the edge) and recompute normals.
let eyeVertsSmoothed = 0;
if (args["smooth-eyes"] && headPrim) {
  const eyes = args["smooth-eyes"].split(";").map((e) => e.split(",").map(Number));
  const P = headPrim.getAttribute("POSITION"), Nrm = headPrim.getAttribute("NORMAL"), idx = headPrim.getIndices().getArray();
  const pa = P.getArray(), vc = P.getCount();
  // Group vertices by position so UV-seam duplicates move together.
  const gOf = new Int32Array(vc), gPos = [], gKey = new Map();
  for (let v = 0; v < vc; v++) {
    const k = `${Math.round(pa[v * 3] * 1e6)},${Math.round(pa[v * 3 + 1] * 1e6)},${Math.round(pa[v * 3 + 2] * 1e6)}`;
    let g = gKey.get(k);
    if (g === undefined) { g = gPos.length; gKey.set(k, g); gPos.push([pa[v * 3], pa[v * 3 + 1], pa[v * 3 + 2]]); }
    gOf[v] = g;
  }
  const G = gPos.length, rx = 0.02, ry = 0.014;
  const w = new Float32Array(G);
  for (let g = 0; g < G; g++) {
    const [x, y, z] = gPos[g];
    for (const [ex, ey, ez] of eyes) {
      if (z < ez - 0.025) continue;
      const e = Math.hypot((x - ex) / rx, (y - ey) / ry);
      w[g] = Math.max(w[g], 1 - Math.min(1, Math.max(0, (e - 0.9) / 0.6)));
    }
  }
  const nb = Array.from({ length: G }, () => new Set());
  for (let t = 0; t < idx.length; t += 3) {
    const a = gOf[idx[t]], b = gOf[idx[t + 1]], c = gOf[idx[t + 2]];
    if (!(w[a] || w[b] || w[c])) continue;
    nb[a].add(b); nb[a].add(c); nb[b].add(a); nb[b].add(c); nb[c].add(a); nb[c].add(b);
  }
  const iters = Number(args["smooth-eyes-iterations"]);
  for (let it = 0; it < iters; it++) {
    const f = 0.5; // plain Laplacian: removes the crease; the small area barely shrinks
    const next = gPos.map((p) => p.slice());
    for (let g = 0; g < G; g++) {
      if (!w[g] || !nb[g].size) continue;
      const avg = [0, 0, 0];
      for (const h of nb[g]) for (let c = 0; c < 3; c++) avg[c] += gPos[h][c] / nb[g].size;
      for (let c = 0; c < 3; c++) next[g][c] = gPos[g][c] + w[g] * f * (avg[c] - gPos[g][c]);
    }
    for (let g = 0; g < G; g++) gPos[g] = next[g];
  }
  // Recompute normals (area-weighted) for moved vertices and their neighbours.
  const gN = Array.from({ length: G }, () => [0, 0, 0]), touched = new Uint8Array(G);
  for (let g = 0; g < G; g++) if (w[g]) { touched[g] = 1; for (const h of nb[g]) touched[h] = 1; }
  for (let t = 0; t < idx.length; t += 3) {
    const a = gOf[idx[t]], b = gOf[idx[t + 1]], c = gOf[idx[t + 2]];
    if (!(touched[a] || touched[b] || touched[c])) continue;
    const A = gPos[a], B = gPos[b], C = gPos[c];
    const e1 = [B[0] - A[0], B[1] - A[1], B[2] - A[2]], e2 = [C[0] - A[0], C[1] - A[1], C[2] - A[2]];
    const n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    for (const g of [a, b, c]) for (let k = 0; k < 3; k++) gN[g][k] += n[k];
  }
  const na = Nrm ? Nrm.getArray() : null;
  for (let v = 0; v < vc; v++) {
    const g = gOf[v];
    if (!touched[g]) continue;
    for (let c = 0; c < 3; c++) pa[v * 3 + c] = gPos[g][c];
    if (na) {
      const n = gN[g], l = Math.hypot(...n) || 1;
      // Blend toward the recomputed normal by smoothing weight (neighbours: full, for continuity).
      const k = w[g] > 0 ? 1 : 0.5;
      const m = [0, 1, 2].map((c) => na[v * 3 + c] * (1 - k) + (n[c] / l) * k), ml = Math.hypot(...m) || 1;
      for (let c = 0; c < 3; c++) na[v * 3 + c] = m[c] / ml;
    }
    if (w[g]) eyeVertsSmoothed++;
  }
  P.setArray(pa);
  if (Nrm) Nrm.setArray(na);
}
// Sliver fix: AI atlases pack tiny triangles from unrelated body parts edge to edge with no
// gutter, so texture filtering blends a neighbour's texel in (denim next to skin) and the
// triangle renders as a speck. Find small triangles whose sampling footprint (their texels
// ± 1) includes texels belonging to a far-away part of the model, give them their own vertices
// and collapse their UV onto their own closest texel, so they sample only that texel.
let sliversFixed = 0, eyeOutliers = 0;
if (args["fix-slivers"] && baseFile) {
  const { width: tw, height: th } = await sharp(baseFile).metadata();
  const maxArea = Number(args["fix-slivers"]), farM = 0.015;
  const prims = [headPrim, bodyPrim].filter(Boolean);
  // Which 3D point does each texel belong to?
  const tpos = new Float32Array(tw * th * 3), towned = new Uint8Array(tw * th);
  const A = [0, 0, 0], B = [0, 0, 0], C = [0, 0, 0], ua = [0, 0], ub = [0, 0], uc = [0, 0];
  const triLoop = (prim, fn) => {
    const P = prim.getAttribute("POSITION"), U = prim.getAttribute("TEXCOORD_0"), idx = prim.getIndices()?.getArray();
    if (!P || !U || !idx) return;
    for (let t = 0; t < idx.length; t += 3) {
      P.getElement(idx[t], A); P.getElement(idx[t + 1], B); P.getElement(idx[t + 2], C);
      U.getElement(idx[t], ua); U.getElement(idx[t + 1], ub); U.getElement(idx[t + 2], uc);
      fn(t, [ua[0] * tw, ua[1] * th], [ub[0] * tw, ub[1] * th], [uc[0] * tw, uc[1] * th]);
    }
  };
  for (const prim of prims) triLoop(prim, (t, pa, pb, pc) => {
    const det = (pb[1] - pc[1]) * (pa[0] - pc[0]) + (pc[0] - pb[0]) * (pa[1] - pc[1]);
    if (Math.abs(det) < 1e-12) return;
    const x0 = Math.max(0, Math.floor(Math.min(pa[0], pb[0], pc[0]))), x1 = Math.min(tw - 1, Math.ceil(Math.max(pa[0], pb[0], pc[0])));
    const y0 = Math.max(0, Math.floor(Math.min(pa[1], pb[1], pc[1]))), y1 = Math.min(th - 1, Math.ceil(Math.max(pa[1], pb[1], pc[1])));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const px = x + 0.5, py = y + 0.5;
      const l1 = ((pb[1] - pc[1]) * (px - pc[0]) + (pc[0] - pb[0]) * (py - pc[1])) / det;
      const l2 = ((pc[1] - pa[1]) * (px - pc[0]) + (pa[0] - pc[0]) * (py - pc[1])) / det;
      const l3 = 1 - l1 - l2;
      if (l1 < -1e-4 || l2 < -1e-4 || l3 < -1e-4) continue;
      const i = y * tw + x;
      towned[i] = 1;
      for (let c = 0; c < 3; c++) tpos[i * 3 + c] = l1 * A[c] + l2 * B[c] + l3 * C[c];
    }
  });
  // Triangles that own no texel of their own (their UVs overlap unrelated triangles) get a
  // dedicated block in unused atlas space, painted with the colour of trusted texels (large
  // islands) around them in 3D.
  const texture = material.getBaseColorTexture();
  const { data: img } = await sharp(texture.getImage()).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const lab = new Int32Array(tw * th), areaOf = [0], stack = [];
  for (let i = 0; i < tw * th; i++) {
    if (!towned[i] || lab[i]) continue;
    const id = areaOf.length; areaOf.push(0); lab[i] = id; stack.push(i);
    while (stack.length) {
      const j = stack.pop(), x = j % tw; areaOf[id]++;
      for (const k of [x > 0 ? j - 1 : -1, x < tw - 1 ? j + 1 : -1, j - tw, j + tw]) if (k >= 0 && k < tw * th && towned[k] && !lab[k]) { lab[k] = id; stack.push(k); }
    }
  }
  const trustedArea = 1024 * (tw * th) / (2048 * 2048), cellM = 0.004, field = new Map();
  const ck = (p) => p.map((v) => Math.floor(v / cellM)).join(",");
  // Near the eyes only skin-like texels count: eye whites, iris and lashes would turn repaired skin grey.
  const eyeCentres = args["smooth-eyes"] ? args["smooth-eyes"].split(";").map((e) => e.split(",").map(Number)) : [];
  // Painted lash lines and lid shadows are warm too, so near the eyes skin must also be bright.
  const nearEye = (i) => eyeCentres.some((e) => Math.hypot(tpos[i * 3] - e[0], tpos[i * 3 + 1] - e[1], tpos[i * 3 + 2] - e[2]) < 0.03);
  const skinLike = (i) => { const r = img[i * 3], g = img[i * 3 + 1], b = img[i * 3 + 2]; return r >= 165 && r >= b + 25 && r >= g; };
  for (let i = 0; i < tw * th; i++) {
    if (!towned[i] || areaOf[lab[i]] < trustedArea) continue;
    if (eyeCentres.length && nearEye(i) && !skinLike(i)) continue;
    const k = ck([tpos[i * 3], tpos[i * 3 + 1], tpos[i * 3 + 2]]);
    let e = field.get(k);
    if (!e) field.set(k, (e = [0, 0, 0, 0]));
    e[0] += img[i * 3]; e[1] += img[i * 3 + 1]; e[2] += img[i * 3 + 2]; e[3]++;
  }
  const colourAt = (p) => {
    const b = p.map((v) => Math.floor(v / cellM));
    for (const R of [1, 2, 4]) {
      const sum = [0, 0, 0, 0];
      for (let dz = -R; dz <= R; dz++) for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) {
        const e = field.get(`${b[0] + dx},${b[1] + dy},${b[2] + dz}`);
        if (e) for (let c = 0; c < 4; c++) sum[c] += e[c];
      }
      if (sum[3]) return sum.slice(0, 3).map((v) => Math.round(v / sum[3]));
    }
    return null;
  };
  const taken = new Uint8Array(tw * th);
  let scan = 0, imgChanged = false;
  // Dedicated blocks are 8×8 and aligned to WebP's coding blocks, so lossy compression can't
  // blend stray neighbouring colours into them; triangles sample the centre.
  const BS = 8;
  const freeBlock = () => {
    for (; scan < (tw / BS) * (th / BS); scan++) {
      const bx = (scan % (tw / BS)) * BS, by = Math.floor(scan / (tw / BS)) * BS;
      let ok = true;
      for (let y = by; y < by + BS && ok; y++) for (let x = bx; x < bx + BS; x++) if (towned[y * tw + x] || taken[y * tw + x]) { ok = false; break; }
      if (!ok) continue;
      scan++;
      for (let y = by; y < by + BS; y++) for (let x = bx; x < bx + BS; x++) taken[y * tw + x] = 1;
      return [bx, by];
    }
    return null;
  };
  // Does a small triangle's sampling footprint reach texels of a far-away part? Also returns its
  // own closest texel.
  const footprint = (pa, pb, pc, cen) => {
    const x0 = Math.max(0, Math.floor(Math.min(pa[0], pb[0], pc[0]) - 0.5)), x1 = Math.min(tw - 1, Math.floor(Math.max(pa[0], pb[0], pc[0]) + 0.5));
    const y0 = Math.max(0, Math.floor(Math.min(pa[1], pb[1], pc[1]) - 0.5)), y1 = Math.min(th - 1, Math.floor(Math.max(pa[1], pb[1], pc[1]) + 0.5));
    let far = false, best = -1, bestD = Infinity;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const i = y * tw + x;
      if (!towned[i]) continue; // unused texel: filled by edge padding
      const d = Math.hypot(tpos[i * 3] - cen[0], tpos[i * 3 + 1] - cen[1], tpos[i * 3 + 2] - cen[2]);
      if (d > farM) far = true;
      if (d < bestD) { bestD = d; best = i; }
    }
    return { far, best, bestD };
  };
  const smallFar = (pa, pb, pc) => {
    const area = Math.abs((pb[0] - pa[0]) * (pc[1] - pa[1]) - (pc[0] - pa[0]) * (pb[1] - pa[1])) / 2;
    if (area >= maxArea) return null;
    const cen = [0, 1, 2].map((c) => (A[c] + B[c] + C[c]) / 3);
    const f = footprint(pa, pb, pc, cen);
    return f.far ? { cen, ...f } : null;
  };
  // Near the eyes even the skin-only field mixes in painted lid creases, so there a repaired
  // triangle takes the median colour its intact mesh neighbours actually show on screen.
  const eyeNeighbourColour = (() => {
    if (!eyeCentres.length) return null;
    const bad = prims.map((prim) => new Uint8Array((prim.getIndices()?.getCount() ?? 0) / 3));
    const vkey = (p) => `${Math.round(p[0] * 1e5)},${Math.round(p[1] * 1e5)},${Math.round(p[2] * 1e5)}`;
    const byVert = new Map(); // position → [prim, triangle offset, ...]
    const near = (p) => eyeCentres.some((e) => Math.hypot(p[0] - e[0], p[1] - e[1], p[2] - e[2]) < 0.035);
    prims.forEach((prim, pi) => triLoop(prim, (t, pa, pb, pc) => {
      if (!near(A)) return;
      if (smallFar(pa, pb, pc)) bad[pi][t / 3] = 1;
      for (const V of [A, B, C]) { const k = vkey(V); let l = byVert.get(k); if (!l) byVert.set(k, (l = [])); l.push(pi, t); }
    }));
    const seen = (pi, t) => `${pi}:${t}`;
    const triColour = (pi, t) => {
      const U = prims[pi].getAttribute("TEXCOORD_0"), idx = prims[pi].getIndices().getArray(), uvp = [0, 0];
      let u = 0, v = 0;
      for (let k = 0; k < 3; k++) { U.getElement(idx[t + k], uvp); u += uvp[0] / 3; v += uvp[1] / 3; }
      const i = Math.min(th - 1, Math.max(0, Math.floor(v * th))) * tw + Math.min(tw - 1, Math.max(0, Math.floor(u * tw)));
      return [img[i * 3], img[i * 3 + 1], img[i * 3 + 2]];
    };
    const colour = (pi, t) => {
      const p = [0, 0, 0];
      let ring = [[pi, t]];
      const visited = new Set([seen(pi, t)]), cols = [];
      for (let depth = 0; depth < 3 && cols.length < 6; depth++) {
        const next = [];
        for (const [qi, q] of ring) {
          const Q = prims[qi].getAttribute("POSITION"), qidx = prims[qi].getIndices().getArray();
          for (let k = 0; k < 3; k++) {
            Q.getElement(qidx[q + k], p);
            const l = byVert.get(vkey(p)) ?? [];
            for (let j = 0; j < l.length; j += 2) {
              const s = seen(l[j], l[j + 1]);
              if (visited.has(s)) continue;
              visited.add(s); next.push([l[j], l[j + 1]]);
              if (!bad[l[j]][l[j + 1] / 3]) cols.push(triColour(l[j], l[j + 1]));
            }
          }
        }
        ring = next;
      }
      if (cols.length < 3) return null;
      return [0, 1, 2].map((c) => cols.map((x) => x[c]).sort((a, b) => a - b)[cols.length >> 1]);
    };
    return { colour, own: triColour, near };
  })();
  // The eye itself (lids, lashes, iris) is left alone; only the skin around it is checked.
  const inEyeOval = (p) => eyeCentres.some((e) => ((p[0] - e[0]) / 0.02) ** 2 + ((p[1] - e[1]) / 0.012) ** 2 < 1);
  const warmSkin = (c) => c[0] >= 165 && c[0] >= c[2] + 25 && c[0] >= c[1];

  for (const [pi, prim] of prims.entries()) {
    const uv = prim.getAttribute("TEXCOORD_0"), idxAcc = prim.getIndices();
    if (!uv || !idxAcc) continue;
    const collapse = new Map(); // triangle offset → [u, v]
    triLoop(prim, (t, pa, pb, pc) => {
      const sf = smallFar(pa, pb, pc);
      if (!sf) {
        // Near the eyes, a small triangle whose own colour stands out from the skin around it
        // (grey or dark flakes Meshy painted) gets a block of its neighbours' colour.
        if (!eyeNeighbourColour || !eyeNeighbourColour.near(A)) return;
        const area = Math.abs((pb[0] - pa[0]) * (pc[1] - pa[1]) - (pc[0] - pa[0]) * (pb[1] - pa[1])) / 2;
        const cen = [0, 1, 2].map((c) => (A[c] + B[c] + C[c]) / 3);
        if (area >= maxArea || inEyeOval(cen)) return;
        const m = eyeNeighbourColour.colour(pi, t), own = eyeNeighbourColour.own(pi, t);
        if (!m || !warmSkin(m) || Math.max(...[0, 1, 2].map((c) => Math.abs(own[c] - m[c]))) <= 45) return;
        const blk = freeBlock();
        if (!blk) return;
        const [bx, by] = blk;
        for (let y = by; y < by + BS; y++) for (let x = bx; x < bx + BS; x++) for (let c = 0; c < 3; c++) img[(y * tw + x) * 3 + c] = m[c];
        imgChanged = true; eyeOutliers++;
        collapse.set(t, [(bx + BS / 2) / tw, (by + BS / 2) / th]);
        return;
      }
      const { cen, best, bestD } = sf;
      const colour = eyeNeighbourColour?.colour(pi, t) ?? colourAt(cen);
      // Collapse onto its own texel — unless that texel's colour is clearly off for this spot, or
      // a differently coloured neighbour texel would bleed into it through lossy compression.
      const diff = (i, c3) => Math.max(...[0, 1, 2].map((c) => Math.abs(img[i * 3 + c] - c3[c])));
      const own = best >= 0 ? [img[best * 3], img[best * 3 + 1], img[best * 3 + 2]] : null;
      const calm = (i) => { const x = i % tw, y = Math.floor(i / tw);
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx, yy = y + dy;
          if (xx >= 0 && yy >= 0 && xx < tw && yy < th && towned[yy * tw + xx] && diff(yy * tw + xx, own) > 60) return false;
        }
        return true; };
      if (best >= 0 && bestD <= farM && !(eyeCentres.length && nearEye(best) && !skinLike(best)) && (!colour || diff(best, colour) <= 35) && calm(best)) {
        collapse.set(t, [((best % tw) + 0.5) / tw, (Math.floor(best / tw) + 0.5) / th]);
        return;
      }
      const blk = colour && freeBlock();
      if (!blk) return;
      const [bx, by] = blk;
      for (let y = by; y < by + BS; y++) for (let x = bx; x < bx + BS; x++) for (let c = 0; c < 3; c++) img[(y * tw + x) * 3 + c] = colour[c];
      imgChanged = true;
      collapse.set(t, [(bx + BS / 2) / tw, (by + BS / 2) / th]);
    });
    if (!collapse.size) continue;
    const idx = Array.from(idxAcc.getArray());
    const semantics = prim.listSemantics();
    const accs = semantics.map((s) => prim.getAttribute(s));
    const cols = accs.map((acc) => Array.from(acc.getArray()));
    let count = accs[0].getCount();
    for (const [t, [cu, cv]] of collapse) {
      for (let k = 0; k < 3; k++) {
        const src = idx[t + k];
        accs.forEach((acc, s) => {
          const n = acc.getElementSize();
          for (let e = 0; e < n; e++) cols[s].push(cols[s][src * n + e]);
          if (semantics[s] === "TEXCOORD_0") { cols[s][count * n] = cu; cols[s][count * n + 1] = cv; }
        });
        idx[t + k] = count++;
      }
      sliversFixed++;
    }
    accs.forEach((acc, s) => acc.setArray(new (acc.getArray().constructor)(cols[s])));
    idxAcc.setArray(count > 65535 ? Uint32Array.from(idx) : Uint16Array.from(idx));
  }
  if (imgChanged) texture.setImage(await sharp(img, { raw: { width: tw, height: th, channels: 3 } }).png().toBuffer()).setMimeType("image/png");
}
await doc.transform(
  prune(),
  dedup(),
  args["color-format"] === "jpeg"
    // Full-resolution chroma: lossy WebP halves colour resolution, which bleeds neighbouring
    // islands into tiny triangles of tightly packed AI atlases.
    ? textureCompress({ encoder: sharp, targetFormat: "jpeg", slots: /^baseColorTexture$/, resize: [colorTexSize, colorTexSize], quality: 92, chromaSubsampling: "4:4:4" })
    : textureCompress({ encoder: sharp, targetFormat: "webp", slots: /^baseColorTexture$/, resize: [colorTexSize, colorTexSize], quality: 95 }),
  textureCompress({ encoder: sharp, targetFormat: "webp", slots: /^normalTexture$/, resize: [colorTexSize, colorTexSize], quality: 92 }),
  textureCompress({ encoder: sharp, targetFormat: "webp", slots: /^(?!baseColorTexture$|normalTexture$)/, resize: [texSize, texSize], quality: 85 }),
);
let outTris = 0;
for (const m of doc.getRoot().listMeshes()) for (const p of m.listPrimitives()) outTris += (p.getIndices()?.getCount() ?? 0) / 3;
// Finer UV quantization than the default (12 bits) so face texels don't shift.
await doc.transform(meshopt({ encoder: MeshoptEncoder, level: "medium", quantizeTexcoord: 14, quantizeNormal: 10 }));

const io = new NodeIO()
  .registerExtensions([EXTMeshoptCompression, KHRMeshQuantization, EXTTextureWebP])
  .registerDependencies({ "meshopt.encoder": MeshoptEncoder });
await mkdir(dirname(args.out), { recursive: true });
await io.write(args.out, doc);

console.log(JSON.stringify({
  in: basename(args.in),
  out: args.out,
  sourceTriangles: Math.round(srcTris),
  triangles: Math.round(outTris),
  headTrianglesSource: headTris,
  sliversFixed,
  eyeOutliers,
  eyeVertsSmoothed,
  sourceSizeM: { x: +(size.x * scale).toFixed(3), y: targetHeight, z: +(size.z * scale).toFixed(3) },
  bytes: statSync(args.out).size,
  textures: { baseColor: !!baseFile, normal: !!normalFile, roughness: !!roughFile, metallic: !!metalFile, emission: !!emissionFile },
}));
