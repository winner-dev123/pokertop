#!/usr/bin/env node
/**
 * FBX (e.g. Meshy AI "texture" export) → web-ready avatar GLB.
 *
 *   pnpm --filter @pokertop/asset-pipeline avatar -- --in model.fbx --out apps/web/public/avatars/<id>.glb
 *
 * Options:
 *   --triangles <n>   target triangle budget (default 40000)
 *   --height <m>      normalized standing height in metres (default 1.70)
 *   --texture <px>    max texture size (default 1024)
 *   --yaw <deg>       extra rotation about Y so the model faces +Z (default 0)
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
import { dedup, meshopt, prune, simplify, textureCompress, weld } from "@gltf-transform/functions";
import { MeshoptEncoder, MeshoptSimplifier } from "meshoptimizer";
import sharp from "sharp";
import * as THREE from "three";
import { FBXLoader } from "three/examples/jsm/loaders/FBXLoader.js";

const { values: args } = parseArgs({
  options: {
    in: { type: "string" },
    out: { type: "string" },
    triangles: { type: "string", default: "40000" },
    height: { type: "string", default: "1.70" },
    texture: { type: "string", default: "1024" },
    yaw: { type: "string", default: "0" },
  },
});
if (!args.in || !args.out) {
  console.error("usage: --in <model.fbx> --out <avatar.glb> [--triangles 40000] [--height 1.70] [--texture 1024] [--yaw 0]");
  process.exit(1);
}
const targetTris = Number(args.triangles);
const targetHeight = Number(args.height);
const texSize = Number(args.texture);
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
// 3. glTF document.
const doc = new Document();
doc.createBuffer();
const indices = new Uint32Array(vertexCount);
for (let i = 0; i < vertexCount; i++) indices[i] = i;
const prim = doc.createPrimitive()
  .setIndices(doc.createAccessor().setArray(indices))
  .setAttribute("POSITION", doc.createAccessor().setType("VEC3").setArray(pos))
  .setAttribute("NORMAL", doc.createAccessor().setType("VEC3").setArray(nrm))
  .setAttribute("TEXCOORD_0", doc.createAccessor().setType("VEC2").setArray(uv));

const stem = join(dirname(args.in), basename(args.in, ".fbx"));
const find = (suffix) => (existsSync(`${stem}${suffix}.png`) ? `${stem}${suffix}.png` : null);
const image = async (file) => {
  // Re-encode to PNG so mislabelled inputs (e.g. WebP data in a .png) are valid.
  return { data: await sharp(file).png().toBuffer(), mime: "image/png" };
};
const material = doc.createMaterial(basename(args.in, ".fbx")).setMetallicFactor(0).setRoughnessFactor(0.75);

const baseFile = find("");
if (baseFile) {
  const { data, mime } = await image(baseFile);
  material.setBaseColorTexture(doc.createTexture("baseColor").setImage(data).setMimeType(mime));
}
const normalFile = find("_normal");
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
  for (let i = 0; i < w * h; i++) { rgb[i * 3] = 255; rgb[i * 3 + 1] = g[i]; rgb[i * 3 + 2] = b[i]; }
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
prim.setMaterial(material);
const mesh = doc.createMesh("avatar").addPrimitive(prim);
const node = doc.createNode("avatar").setMesh(mesh);
doc.createScene("scene").addChild(node);
doc.getRoot().getAsset().generator = "PokerTop asset-pipeline (fbx-to-avatar-glb)";

// ---------------------------------------------------------------------------
// 4. Optimize.
await MeshoptEncoder.ready;
await MeshoptSimplifier.ready;
const ratio = Math.min(1, targetTris / srcTris);
await doc.transform(
  weld(),
  simplify({ simplifier: MeshoptSimplifier, ratio, error: 0.01 }),
  prune(),
  dedup(),
  textureCompress({ encoder: sharp, targetFormat: "webp", resize: [texSize, texSize], quality: 85 }),
);
let outTris = 0;
for (const m of doc.getRoot().listMeshes()) for (const p of m.listPrimitives()) outTris += (p.getIndices()?.getCount() ?? 0) / 3;
await doc.transform(meshopt({ encoder: MeshoptEncoder, level: "medium" }));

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
  sourceSizeM: { x: +(size.x * scale).toFixed(3), y: targetHeight, z: +(size.z * scale).toFixed(3) },
  bytes: statSync(args.out).size,
  textures: { baseColor: !!baseFile, normal: !!normalFile, roughness: !!roughFile, metallic: !!metalFile, emission: !!emissionFile },
}));
