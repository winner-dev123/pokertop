#!/usr/bin/env node
/**
 * Static character mesh with one or more materials (GLB/glTF, or FBX + texture maps) → web-ready
 * unrigged avatar GLB, ready for landmarks and rig-avatar.mjs. Use fbx-to-avatar-glb.mjs for
 * single-texture Meshy FBX exports (it has AI-atlas repairs this tool doesn't need).
 *
 *   node src/mesh-to-avatar-glb.mjs --in model.glb --out <id>-src.glb [--height 1.70] [--yaw 0]
 *   node src/mesh-to-avatar-glb.mjs --in model.fbx --maps maps.json --out <id>-src.glb
 *
 * --maps (FBX only): JSON object, FBX material name (or "*") → { baseColor, normal, roughness,
 *   metallic, opacity, alpha: "OPAQUE"|"MASK"|"BLEND", skip: true, dropMasks: [files] } with file paths
 *   relative to the JSON file. dropMasks removes triangles whose texture position is white in any of
 *   the masks (e.g. a scanned prop such as a carried bag).
 *   `normalGreen: "directx"` flips the green channel of a DirectX normal map. Also: cutoff, doubleSided,
 *   roughnessValue, color (fallback base colour). Openings left by dropMasks are capped.
 * Skinned FBX meshes are taken in their bind pose.
 * --exclude <regex>  drop meshes whose name matches (e.g. "Tongue|TearLine|EyeOcclusion").
 * --triangles <n>  triangle budget for the whole character (default 250000); --error <e> caps
 *   the simplification error relative to the model size (default 0.0003), which is what keeps faces intact.
 * --color-texture <px>  max base colour / normal size (default 2048); --texture <px> other maps (default 1024).
 * --min-roughness <r>  roughness floor (default 0.4) so skin doesn't look wet.
 *
 * Normalises the figure to --height with feet on y = 0, centred on x/z, facing +Z (after --yaw).
 * Output: one mesh node at the scene root, one primitive per material, meshopt-compressed, WebP
 * textures. Inputs are read as data only.
 */
import { readFileSync, existsSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { Document, NodeIO } from "@gltf-transform/core";
import { EXTMeshoptCompression, EXTTextureWebP, KHRMeshQuantization, KHRMaterialsSpecular, KHRTextureTransform } from "@gltf-transform/extensions";
import { dequantize, meshopt, prune, simplifyPrimitive, textureCompress, weld } from "@gltf-transform/functions";
import { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } from "meshoptimizer";
import sharp from "sharp";
import * as THREE from "three";
import { FBXLoader } from "three/examples/jsm/loaders/FBXLoader.js";

const { values: args } = parseArgs({
  options: {
    in: { type: "string" }, out: { type: "string" }, maps: { type: "string" },
    height: { type: "string", default: "1.70" }, yaw: { type: "string", default: "0" },
    triangles: { type: "string", default: "250000" }, error: { type: "string", default: "0.0003" },
    "color-texture": { type: "string", default: "2048" }, texture: { type: "string", default: "1024" },
    "min-roughness": { type: "string", default: "0.4" }, exclude: { type: "string" },
  },
});
if (!args.in || !args.out) { console.error("usage: --in <model.glb|.fbx> [--maps maps.json] --out <out.glb>"); process.exit(1); }
const colorSize = Number(args["color-texture"]), texSize = Number(args.texture);
const minRough = Math.round(Number(args["min-roughness"]) * 255);
const exclude = args.exclude ? new RegExp(args.exclude, "i") : null;
await MeshoptDecoder.ready; await MeshoptEncoder.ready; await MeshoptSimplifier.ready;
const io = new NodeIO()
  .registerExtensions([EXTMeshoptCompression, KHRMeshQuantization, EXTTextureWebP, KHRMaterialsSpecular, KHRTextureTransform])
  .registerDependencies({ "meshopt.decoder": MeshoptDecoder, "meshopt.encoder": MeshoptEncoder });

/** Source parts: { name, pos: Float32Array (non-indexed, world), nrm, uv, mat: { baseColor?, normal?, mr?, roughness?, metallic?, opacity?, alpha, color } } */
const parts = [];
const isFbx = /\.fbx$/i.test(args.in);
if (!isFbx) {
  const src = await io.read(args.in);
  await src.transform(dequantize());
  for (const node of src.getRoot().listNodes()) {
    const mesh = node.getMesh();
    if (!mesh || (exclude && exclude.test(node.getName() + " " + mesh.getName()))) continue;
    const m = new THREE.Matrix4().fromArray(node.getWorldMatrix()), nm = new THREE.Matrix3().getNormalMatrix(m);
    for (const p of mesh.listPrimitives()) {
      const P = p.getAttribute("POSITION"), N = p.getAttribute("NORMAL"), U = p.getAttribute("TEXCOORD_0");
      const idx = p.getIndices()?.getArray() ?? Uint32Array.from({ length: P.getCount() }, (_, i) => i);
      const pos = new Float32Array(idx.length * 3), nrm = new Float32Array(idx.length * 3), uv = new Float32Array(idx.length * 2);
      const v = new THREE.Vector3(), a = [0, 0, 0], u = [0, 0];
      idx.forEach((i, k) => {
        v.fromArray(P.getElement(i, a)).applyMatrix4(m); v.toArray(pos, k * 3);
        if (N) { v.fromArray(N.getElement(i, a)).applyMatrix3(nm).normalize(); v.toArray(nrm, k * 3); }
        if (U) { U.getElement(i, u); uv[k * 2] = u[0]; uv[k * 2 + 1] = u[1]; }
      });
      const mt = p.getMaterial();
      const img = (t) => (t ? { data: Buffer.from(t.getImage()), mime: t.getMimeType() } : null);
      parts.push({
        name: mt?.getName() || mesh.getName(), pos, nrm: N ? nrm : null, uv,
        mat: {
          baseColor: img(mt?.getBaseColorTexture()), normal: img(mt?.getNormalTexture()), mr: img(mt?.getMetallicRoughnessTexture()),
          alpha: mt?.getAlphaMode() ?? "OPAQUE", cutoff: mt?.getAlphaCutoff() ?? 0.5, color: mt?.getBaseColorFactor() ?? [1, 1, 1, 1],
          metallic: mt?.getMetallicFactor() ?? 0, roughness: mt?.getRoughnessFactor() ?? 1, doubleSided: mt?.getDoubleSided() ?? false,
        },
      });
    }
  }
} else {
  THREE.TextureLoader.prototype.load = () => new THREE.Texture();
  const maps = args.maps ? JSON.parse(readFileSync(args.maps, "utf8")) : {};
  const mapDir = args.maps ? dirname(resolve(args.maps)) : ".";
  const file = (f) => (f ? resolve(mapDir, f) : null);
  const buf = readFileSync(args.in);
  const root = new FBXLoader().parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), "");
  root.updateMatrixWorld(true);
  var drops = [];
  root.traverse((o) => {
    if (!o.isMesh || (exclude && exclude.test(o.name))) return;
    let g = o.geometry.clone();
    g.applyMatrix4(o.isSkinnedMesh ? o.bindMatrix : o.matrixWorld); // skinned: bind pose
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    const groups = g.groups.length ? g.groups : [{ start: 0, count: g.index ? g.index.count : g.attributes.position.count, materialIndex: 0 }];
    const idx = g.index ? g.index.array : null, P = g.attributes.position, N = g.attributes.normal, U = g.attributes.uv;
    for (const gr of groups) {
      const mt = mats[gr.materialIndex] ?? mats[0];
      const spec = maps[mt.name] ?? maps[o.name] ?? maps["*"] ?? {};
      if (spec.skip) continue;
      const n = gr.count, pos = new Float32Array(n * 3), nrm = new Float32Array(n * 3), uv = new Float32Array(n * 2);
      for (let k = 0; k < n; k++) {
        const i = idx ? idx[gr.start + k] : gr.start + k;
        pos[k * 3] = P.getX(i); pos[k * 3 + 1] = P.getY(i); pos[k * 3 + 2] = P.getZ(i);
        if (N) { nrm[k * 3] = N.getX(i); nrm[k * 3 + 1] = N.getY(i); nrm[k * 3 + 2] = N.getZ(i); }
        if (U) { uv[k * 2] = U.getX(i); uv[k * 2 + 1] = 1 - U.getY(i); } // glTF UV origin is top-left
      }
      const read = (f) => (f && existsSync(file(f)) ? { file: file(f) } : null);
      drops.push(...(spec.dropMasks ?? []).map((f) => ({ part: parts.length, file: file(f) })));
      parts.push({
        name: `${o.name}:${mt.name}`, pos, nrm: N ? nrm : null, uv,
        mat: {
          baseColor: read(spec.baseColor), normal: read(spec.normal), roughnessFile: read(spec.roughness), metallicFile: read(spec.metallic),
          opacityFile: read(spec.opacity), normalGreen: spec.normalGreen, alpha: spec.alpha ?? "OPAQUE", cutoff: spec.cutoff ?? 0.5,
          color: spec.color ?? [1, 1, 1, 1], metallic: 0, roughness: spec.roughnessValue ?? 0.75, doubleSided: !!spec.doubleSided,
        },
      });
    }
  });
}
if (!parts.length) throw new Error("no meshes");
// Drop masked triangles (props scanned with the figure).
let dropped = 0;
for (const { part, file } of typeof drops === "undefined" ? [] : drops) {
  const { data, info } = await sharp(file).greyscale().raw().toBuffer({ resolveWithObject: true });
  const p = parts[part], keep = [];
  for (let t = 0; t < p.pos.length / 9; t++) {
    const u = (p.uv[t * 6] + p.uv[t * 6 + 2] + p.uv[t * 6 + 4]) / 3, v = (p.uv[t * 6 + 1] + p.uv[t * 6 + 3] + p.uv[t * 6 + 5]) / 3;
    const x = Math.min(info.width - 1, Math.max(0, Math.floor(u * info.width))), y = Math.min(info.height - 1, Math.max(0, Math.floor(v * info.height)));
    if (data[y * info.width + x] > 127) dropped++; else keep.push(t);
  }
  const sel = (arr, k) => { const out = new Float32Array(keep.length * k * 3); keep.forEach((t, i) => out.set(arr.subarray(t * k * 3, t * k * 3 + k * 3), i * k * 3)); return out; };
  const before = { pos: p.pos, uv: p.uv, nrm: p.nrm }, T = p.pos.length / 9;
  p.pos = sel(p.pos, 3); if (p.nrm) p.nrm = sel(p.nrm, 3); p.uv = sel(p.uv, 2);
  capOpenings(p, before, T);
}

/**
 * Caps the openings left by dropped triangles (the scan has no surface behind a removed prop):
 * boundary loops of the kept surface that were interior edges before are ear-clipped in their best
 * plane; each cap triangle takes the texture position of one rim corner, so it is coloured like the
 * surrounding cloth.
 */
function capOpenings(p, before, T0) {
  const key = (arr, i) => `${Math.round(arr[i * 3] * 1e4)},${Math.round(arr[i * 3 + 1] * 1e4)},${Math.round(arr[i * 3 + 2] * 1e4)}`;
  const edgeCount = (pos) => {
    const c = new Map();
    for (let v = 0; v < pos.length / 3; v += 3) for (let e = 0; e < 3; e++) {
      const a = key(pos, v + e), b = key(pos, v + ((e + 1) % 3)), k = a < b ? a + "|" + b : b + "|" + a;
      c.set(k, (c.get(k) ?? 0) + 1);
    }
    return c;
  };
  const was = edgeCount(before.pos), now = edgeCount(p.pos);
  const next = new Map(), vtx = new Map();
  for (let v = 0; v < p.pos.length / 3; v += 3) for (let e = 0; e < 3; e++) {
    const ia = v + e, ib = v + ((e + 1) % 3), a = key(p.pos, ia), b = key(p.pos, ib), k = a < b ? a + "|" + b : b + "|" + a;
    if (now.get(k) === 1 && was.get(k) === 2) { next.set(a, b); vtx.set(a, ia); }
  }
  const add = { pos: [], nrm: [], uv: [] }, used = new Set();
  let caps = 0;
  for (const start of next.keys()) {
    if (used.has(start)) continue;
    const loop = [];
    let cur = start;
    while (!used.has(cur) && next.has(cur) && loop.length < 5000) { used.add(cur); loop.push(vtx.get(cur)); cur = next.get(cur); }
    if (cur !== start || loop.length < 3) continue;
    loop.reverse();
    const P = loop.map((i) => [p.pos[i * 3], p.pos[i * 3 + 1], p.pos[i * 3 + 2]]);
    const n = [0, 0, 0], c = [0, 0, 0];
    P.forEach((q, k) => { const r = P[(k + 1) % P.length]; n[0] += (q[1] - r[1]) * (q[2] + r[2]); n[1] += (q[2] - r[2]) * (q[0] + r[0]); n[2] += (q[0] - r[0]) * (q[1] + r[1]); for (let j = 0; j < 3; j++) c[j] += q[j] / P.length; });
    const nl = Math.hypot(...n) || 1, nz = n.map((x) => x / nl), ref = Math.abs(nz[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    let u = cross(nz, ref); const ul = Math.hypot(...u); u = u.map((x) => x / ul); const w = cross(nz, u);
    const P2 = P.map((q) => { const d = [q[0] - c[0], q[1] - c[1], q[2] - c[2]]; return [d[0] * u[0] + d[1] * u[1] + d[2] * u[2], d[0] * w[0] + d[1] * w[1] + d[2] * w[2]]; });
    for (const tri of earClip(P2)) {
      const uvFrom = loop[tri[0]];
      for (const k of tri) {
        const i = loop[k];
        add.pos.push(p.pos[i * 3], p.pos[i * 3 + 1], p.pos[i * 3 + 2]);
        add.nrm.push(...nz);
        add.uv.push(p.uv[uvFrom * 2], p.uv[uvFrom * 2 + 1]);
      }
      caps++;
    }
  }
  const cat = (a, b) => { const o = new Float32Array(a.length + b.length); o.set(a); o.set(b, a.length); return o; };
  p.pos = cat(p.pos, add.pos); p.uv = cat(p.uv, add.uv); if (p.nrm) p.nrm = cat(p.nrm, add.nrm);
  console.error(`capped openings: ${caps} triangles`);
}

/** Ear-clipping triangulation of a simple polygon (2D points); triangles keep the polygon's winding. */
function earClip(P2) {
  const cross = (a, b, c) => (P2[b][0] - P2[a][0]) * (P2[c][1] - P2[a][1]) - (P2[b][1] - P2[a][1]) * (P2[c][0] - P2[a][0]);
  let area = 0;
  for (let i = 0; i < P2.length; i++) { const j = (i + 1) % P2.length; area += P2[i][0] * P2[j][1] - P2[j][0] * P2[i][1]; }
  const sgn = area < 0 ? -1 : 1;
  const inTri = (p, a, b, c) => cross(a, b, p) * sgn > 0 && cross(b, c, p) * sgn > 0 && cross(c, a, p) * sgn > 0;
  let ring = P2.map((_, i) => i);
  const out = [];
  while (ring.length > 3) {
    let clipped = false;
    for (let k = 0; k < ring.length; k++) {
      const a = ring[(k + ring.length - 1) % ring.length], b = ring[k], c = ring[(k + 1) % ring.length];
      if (cross(a, b, c) * sgn <= 1e-14) continue;
      if (ring.some((j) => j !== a && j !== b && j !== c && inTri(j, a, b, c))) continue;
      out.push([a, b, c]); ring.splice(k, 1); clipped = true; break;
    }
    if (!clipped) { for (let k = 1; k + 1 < ring.length; k++) out.push([ring[0], ring[k], ring[k + 1]]); ring = []; }
  }
  if (ring.length === 3) out.push(ring);
  return out;
}

// Normalise: yaw, height, feet on y = 0, centred.
const yaw = THREE.MathUtils.degToRad(Number(args.yaw)), cy = Math.cos(yaw), sy = Math.sin(yaw);
const box = new THREE.Box3();
for (const p of parts) {
  for (let i = 0; i < p.pos.length; i += 3) {
    const x = p.pos[i], z = p.pos[i + 2];
    p.pos[i] = x * cy + z * sy; p.pos[i + 2] = -x * sy + z * cy;
    if (p.nrm) { const nx = p.nrm[i], nz = p.nrm[i + 2]; p.nrm[i] = nx * cy + nz * sy; p.nrm[i + 2] = -nx * sy + nz * cy; }
    box.expandByPoint(new THREE.Vector3(p.pos[i], p.pos[i + 1], p.pos[i + 2]));
  }
}
const size = box.getSize(new THREE.Vector3()), scale = Number(args.height) / size.y;
const cx = (box.min.x + box.max.x) / 2, cz = (box.min.z + box.max.z) / 2;
for (const p of parts) for (let i = 0; i < p.pos.length; i += 3) {
  p.pos[i] = (p.pos[i] - cx) * scale; p.pos[i + 1] = (p.pos[i + 1] - box.min.y) * scale; p.pos[i + 2] = (p.pos[i + 2] - cz) * scale;
}

// Document.
const doc = new Document();
const buffer = doc.createBuffer();
const mesh = doc.createMesh("avatar");
const enc = async (input, max, { flipGreen = false, sharpen = false } = {}) => {
  let img = sharp(input.data ?? input.file);
  const meta = await img.metadata();
  if (Math.max(meta.width, meta.height) > max) img = img.resize(max, max, { fit: "inside" });
  if (sharpen) img = img.sharpen({ sigma: 0.5, m1: 0.4, m2: 1.2 });
  if (flipGreen) img = sharp(await img.removeAlpha().recomb([[1, 0, 0], [0, -1, 0], [0, 0, 1]]).linear([1, 1, 1], [0, 255, 0]).png().toBuffer());
  return img.png().toBuffer();
};
let totalTris = 0;
for (const p of parts) totalTris += p.pos.length / 9;
const budget = Number(args.triangles);
for (const p of parts) {
  const n = p.pos.length / 3;
  const prim = doc.createPrimitive()
    .setIndices(doc.createAccessor().setArray(Uint32Array.from({ length: n }, (_, i) => i)).setBuffer(buffer))
    .setAttribute("POSITION", doc.createAccessor().setType("VEC3").setArray(p.pos).setBuffer(buffer))
    .setAttribute("TEXCOORD_0", doc.createAccessor().setType("VEC2").setArray(p.uv).setBuffer(buffer));
  if (p.nrm) prim.setAttribute("NORMAL", doc.createAccessor().setType("VEC3").setArray(p.nrm).setBuffer(buffer));
  const m = p.mat, mat = doc.createMaterial(p.name).setBaseColorFactor(m.color).setMetallicFactor(m.metallic).setRoughnessFactor(m.roughness)
    .setDoubleSided(m.doubleSided || m.alpha !== "OPAQUE");
  let alphaMode = m.alpha;
  if (m.baseColor) {
    let color = await enc(m.baseColor, colorSize, { sharpen: true });
    if (m.opacityFile) { // separate opacity map → base colour alpha
      const { width, height } = await sharp(color).metadata();
      const a = await sharp(m.opacityFile.file).resize(width, height).greyscale().extractChannel(0).raw().toBuffer();
      color = await sharp(color).removeAlpha().joinChannel(a, { raw: { width, height, channels: 1 } }).png().toBuffer();
      if (alphaMode === "OPAQUE") alphaMode = "MASK";
    }
    mat.setBaseColorTexture(doc.createTexture("baseColor").setImage(color).setMimeType("image/png"));
  }
  mat.setAlphaMode(alphaMode);
  if (alphaMode === "MASK") mat.setAlphaCutoff(m.cutoff);
  if (m.normal) mat.setNormalTexture(doc.createTexture("normal").setImage(await enc(m.normal, colorSize, { flipGreen: m.normalGreen === "directx" })).setMimeType("image/png"));
  if (m.mr || m.roughnessFile || m.metallicFile) {
    let w, h, rough, metal;
    if (m.mr) {
      const raw = await sharp(m.mr.data).resize(texSize, texSize, { fit: "inside" }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
      w = raw.info.width; h = raw.info.height;
      rough = Buffer.alloc(w * h); metal = Buffer.alloc(w * h);
      for (let i = 0; i < w * h; i++) { rough[i] = raw.data[i * 3 + 1]; metal[i] = raw.data[i * 3 + 2]; }
    } else {
      const ref = await sharp((m.roughnessFile ?? m.metallicFile).file).metadata();
      w = Math.min(ref.width, texSize); h = Math.min(ref.height, texSize);
      const gray = async (f, fill) => (f ? sharp(f.file).resize(w, h).greyscale().extractChannel(0).raw().toBuffer() : Buffer.alloc(w * h, fill));
      [rough, metal] = await Promise.all([gray(m.roughnessFile, 191), gray(m.metallicFile, 0)]);
    }
    const rgb = Buffer.alloc(w * h * 3);
    for (let i = 0; i < w * h; i++) { rgb[i * 3] = 255; rgb[i * 3 + 1] = Math.max(rough[i], minRough); rgb[i * 3 + 2] = metal[i]; }
    mat.setMetallicRoughnessTexture(doc.createTexture("metallicRoughness").setImage(await sharp(rgb, { raw: { width: w, height: h, channels: 3 } }).png().toBuffer()).setMimeType("image/png"))
      .setMetallicFactor(m.mr ? m.metallic : m.metallicFile ? 1 : 0).setRoughnessFactor(1);
  } else mat.setRoughnessFactor(Math.max(m.roughness, minRough / 255));
  mesh.addPrimitive(prim.setMaterial(mat));
}
doc.createScene("scene").addChild(doc.createNode("avatar").setMesh(mesh));
doc.getRoot().getAsset().generator = "PokerTop asset-pipeline (mesh-to-avatar-glb)";

await doc.transform(weld());
const ratio = Math.min(1, budget / totalTris);
for (const prim of mesh.listPrimitives()) simplifyPrimitive(prim, { simplifier: MeshoptSimplifier, ratio, error: Number(args.error), lockBorder: true });
// Missing normals (rare): flat-free smooth normals from the welded geometry.
for (const prim of mesh.listPrimitives()) if (!prim.getAttribute("NORMAL")) {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(prim.getAttribute("POSITION").getArray(), 3));
  g.setIndex(new THREE.BufferAttribute(prim.getIndices().getArray(), 1));
  g.computeVertexNormals();
  prim.setAttribute("NORMAL", doc.createAccessor().setType("VEC3").setArray(g.attributes.normal.array).setBuffer(buffer));
}
await doc.transform(
  prune(),
  textureCompress({ encoder: sharp, targetFormat: "webp", quality: 90 }),
  meshopt({ encoder: MeshoptEncoder, level: "medium", quantizeTexcoord: 14, quantizeNormal: 10 }),
);
await io.write(args.out, doc);
const outTris = mesh.listPrimitives().reduce((a, p) => a + p.getIndices().getCount() / 3, 0);
console.log(JSON.stringify({ out: args.out, dropped, parts: parts.map((p) => p.name), sourceTriangles: totalTris, triangles: outTris, height: +(size.y * scale).toFixed(3), bytes: statSync(args.out).size }));
