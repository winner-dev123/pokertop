#!/usr/bin/env node
/**
 * Auto-rig a converted avatar GLB: humanoid skeleton + skin weights + ARKit face blendshapes.
 *
 *   node src/rig-avatar.mjs --in apps/web/public/avatars/<id>.glb --rig rigs/<id>.json --out <out.glb>
 *
 * The rig file holds 2D front-view landmarks in model space (see rigs/README.md for how they are
 * detected); depth comes from the mesh. Output joint names follow the Mixamo convention (Hips, Spine,
 * Spine1, Spine2, Neck, Head, Left/RightShoulder, Arm, ForeArm, Hand, UpLeg, Leg, Foot, ToeBase), all in
 * an identity-rotation rest pose, so runtime code can aim bones with simple world-space rotations.
 *
 * Skin weights: every vertex is weighted to nearby bones by distance, but only to bones it is
 * connected to across the surface (geodesic distance close to straight-line distance), so a hand
 * resting on a hip doesn't drag the hip along. Lower-body clothing (skirts, gowns) follows the legs.
 *
 * Face: the head's front is split into its own primitive carrying ARKit-named morph targets
 * (blink, squint, wide, brows, jaw, smile, frown, pucker, funnel, cheeks, sneer, …) built from the
 * Face Landmarker points, so camera tracking drives the character's expression.
 */
import { readFileSync, statSync } from "node:fs";
import { parseArgs } from "node:util";
import { NodeIO } from "@gltf-transform/core";
import { EXTMeshoptCompression, EXTTextureWebP, KHRMeshQuantization } from "@gltf-transform/extensions";
import { dequantize, meshopt, prune, transformMesh } from "@gltf-transform/functions";
import { MeshoptDecoder, MeshoptEncoder } from "meshoptimizer";
import { buildFaceMorphs } from "./face-morphs.mjs";

const { values: args } = parseArgs({
  options: {
    in: { type: "string" },
    out: { type: "string" },
    rig: { type: "string" },
    "no-face": { type: "boolean", default: false },
    "debug-weights": { type: "string" },
  },
});
if (!args.in || !args.out || !args.rig) {
  console.error("usage: rig-avatar.mjs --in <glb> --rig <rig.json> --out <glb>");
  process.exit(1);
}
const rig = JSON.parse(readFileSync(args.rig, "utf8"));

await MeshoptDecoder.ready;
await MeshoptEncoder.ready;
const io = new NodeIO()
  .registerExtensions([EXTMeshoptCompression, KHRMeshQuantization, EXTTextureWebP])
  .registerDependencies({ "meshopt.decoder": MeshoptDecoder, "meshopt.encoder": MeshoptEncoder });
const doc = await io.read(args.in);
await doc.transform(dequantize());
const root = doc.getRoot();
const scene = root.getDefaultScene() ?? root.listScenes()[0];
const meshNode = root.listNodes().find((n) => n.getMesh());
if (!meshNode) throw new Error("no mesh");
if (meshNode.getSkin()) throw new Error("already rigged");
const mesh = meshNode.getMesh();
// Quantization leaves a compensating node transform; bake it so positions are in model metres.
if (meshNode.getParentNode()) throw new Error("mesh node must be at the scene root");
transformMesh(mesh, meshNode.getMatrix());
meshNode.setMatrix([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
const prims = mesh.listPrimitives();

// ---------------------------------------------------------------------------------------------
// Geometry: all primitives as one welded graph.
const vOffset = [];
let V = 0;
for (const p of prims) { vOffset.push(V); V += p.getAttribute("POSITION").getCount(); }
const pos = new Float32Array(V * 3);
prims.forEach((p, pi) => pos.set(p.getAttribute("POSITION").getArray(), vOffset[pi] * 3));
const weldId = new Int32Array(V);
const welded = new Map(); // position key → welded id
{
  const map = welded;
  for (let i = 0; i < V; i++) {
    const k = `${Math.round(pos[i * 3] * 1e5)},${Math.round(pos[i * 3 + 1] * 1e5)},${Math.round(pos[i * 3 + 2] * 1e5)}`;
    let id = map.get(k);
    if (id === undefined) map.set(k, (id = map.size));
    weldId[i] = id;
  }
}
const N = welded.size;
const wpos = new Float32Array(N * 3);
for (let i = 0; i < V; i++) for (let c = 0; c < 3; c++) wpos[weldId[i] * 3 + c] = pos[i * 3 + c];
const tris = []; // welded triangles, flattened
prims.forEach((p, pi) => {
  const idx = p.getIndices().getArray();
  for (let k = 0; k < idx.length; k++) tris.push(weldId[vOffset[pi] + idx[k]]);
});
// CSR adjacency with edge lengths.
const deg = new Int32Array(N + 1);
for (let t = 0; t < tris.length; t += 3) for (let e = 0; e < 3; e++) { deg[tris[t + e] + 1] += 2; }
for (let i = 0; i < N; i++) deg[i + 1] += deg[i];
const adj = new Int32Array(deg[N]), adjLen = new Float32Array(deg[N]), fill = deg.slice(0, N);
const dist3 = (a, b) => Math.hypot(wpos[a * 3] - wpos[b * 3], wpos[a * 3 + 1] - wpos[b * 3 + 1], wpos[a * 3 + 2] - wpos[b * 3 + 2]);
for (let t = 0; t < tris.length; t += 3) for (let e = 0; e < 3; e++) {
  const a = tris[t + e], b = tris[t + ((e + 1) % 3)], d = dist3(a, b);
  adj[fill[a]] = b; adjLen[fill[a]++] = d;
  adj[fill[b]] = a; adjLen[fill[b]++] = d;
}

// Front-view ray casting (rays along -z) to find depth of 2D landmarks.
const CELL = 0.01, grid = new Map();
for (let t = 0; t < tris.length; t += 3) {
  const xs = [0, 1, 2].map((e) => wpos[tris[t + e] * 3]), ys = [0, 1, 2].map((e) => wpos[tris[t + e] * 3 + 1]);
  for (let gx = Math.floor(Math.min(...xs) / CELL); gx <= Math.floor(Math.max(...xs) / CELL); gx++)
    for (let gy = Math.floor(Math.min(...ys) / CELL); gy <= Math.floor(Math.max(...ys) / CELL); gy++) {
      const k = gx * 100000 + gy; let l = grid.get(k); if (!l) grid.set(k, (l = [])); l.push(t);
    }
}
/** z of every surface crossing at (x, y), front (largest z) first. */
function hitsAt(x, y) {
  const out = [];
  for (const t of grid.get(Math.floor(x / CELL) * 100000 + Math.floor(y / CELL)) ?? []) {
    const a = tris[t] * 3, b = tris[t + 1] * 3, c = tris[t + 2] * 3;
    const det = (wpos[b + 1] - wpos[c + 1]) * (wpos[a] - wpos[c]) + (wpos[c] - wpos[b]) * (wpos[a + 1] - wpos[c + 1]);
    if (Math.abs(det) < 1e-14) continue;
    const l1 = ((wpos[b + 1] - wpos[c + 1]) * (x - wpos[c]) + (wpos[c] - wpos[b]) * (y - wpos[c + 1])) / det;
    const l2 = ((wpos[c + 1] - wpos[a + 1]) * (x - wpos[c]) + (wpos[a] - wpos[c]) * (y - wpos[c + 1])) / det;
    const l3 = 1 - l1 - l2;
    if (l1 < 0 || l2 < 0 || l3 < 0) continue;
    out.push(l1 * wpos[a + 2] + l2 * wpos[b + 2] + l3 * wpos[c + 2]);
  }
  return out.sort((p, q) => q - p).filter((z, i, s) => i === 0 || s[i - 1] - z > 1e-4);
}
/** Front-to-back intervals (entry, exit) at (x, y), searching a small neighbourhood if the ray misses. */
function intervalsAt(x, y) {
  for (const r of [0, 0.004, 0.008, 0.015]) {
    for (const [dx, dy] of r ? [[r, 0], [-r, 0], [0, r], [0, -r]] : [[0, 0]]) {
      const h = hitsAt(x + dx, y + dy);
      if (h.length >= 2) { const iv = []; for (let i = 0; i + 1 < h.length; i += 2) iv.push([h[i], h[i + 1]]); return iv; }
    }
  }
  return [];
}
/** Depth of a limb joint: centre of the first real interval; if that interval is much thicker than the limb, sit behind its front. */
function limbZ(x, y, radius, fallback) {
  const iv = intervalsAt(x, y).filter(([a, b]) => a - b > 0.012);
  if (!iv.length) return fallback;
  const [a, b] = iv[0];
  return a - b > radius * 3 ? a - radius : (a + b) / 2;
}
/** Depth of a torso joint: centre of the thickest interval. */
function torsoZ(x, y, fallback) {
  const iv = intervalsAt(x, y);
  if (!iv.length) return fallback;
  const [a, b] = iv.reduce((m, v) => (v[0] - v[1] > m[0] - m[1] ? v : m));
  return (a + b) / 2;
}

// ---------------------------------------------------------------------------------------------
// Skeleton.
const B = rig.body, F = rig.face;
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const lerp = (a, b, t) => add(a, mul(sub(b, a), t));
const norm = (a) => mul(a, 1 / (Math.hypot(...a) || 1));

const hipL2 = B.leftHip, hipR2 = B.rightHip;
const hipMid2 = [(hipL2[0] + hipR2[0]) / 2, (hipL2[1] + hipR2[1]) / 2];
const hipZ = torsoZ(hipMid2[0], hipMid2[1], 0);
const shL = [B.leftShoulder[0], B.leftShoulder[1], 0], shR = [B.rightShoulder[0], B.rightShoulder[1], 0];
const shMid2 = [(shL[0] + shR[0]) / 2, (shL[1] + shR[1]) / 2];
const chestZ = torsoZ(shMid2[0], shMid2[1] - 0.06, hipZ);
shL[2] = torsoZ(shL[0] * 0.8 + shMid2[0] * 0.2, shL[1], chestZ);
shR[2] = torsoZ(shR[0] * 0.8 + shMid2[0] * 0.2, shR[1], chestZ);
const hips = [hipMid2[0], hipMid2[1], hipZ];
const neck = [shMid2[0], shMid2[1] + 0.035, (shL[2] + shR[2]) / 2 - 0.01];
// Head pivot (top of the neck): below the ears, behind the face.
const noseTip = F[1], chin = F[152], earL = F[454], earR = F[234];
const faceFrontZ = intervalsAt(noseTip[0], noseTip[1])[0]?.[0] ?? neck[2] + 0.1;
const head = [(earL[0] + earR[0]) / 2 * 0.5 + noseTip[0] * 0.5, (noseTip[1] + chin[1]) / 2, faceFrontZ - 0.1];
const headTop = add(head, [0, 0.17, 0.01]);
const joints = {}; // name → {pos, parent}
const J = (name, p, parent) => (joints[name] = { pos: p, parent });
J("Hips", hips, null);
J("Spine", lerp(hips, neck, 0.25), "Hips");
J("Spine1", lerp(hips, neck, 0.5), "Spine");
J("Spine2", lerp(hips, neck, 0.75), "Spine1");
J("Neck", neck, "Spine2");
J("Head", head, "Neck");
const limbRadius = { Elbow: 0.035, Wrist: 0.025, Knee: 0.05, Ankle: 0.035 };
for (const [side, s] of [["Left", "left"], ["Right", "right"]]) {
  const sh = side === "Left" ? shL : shR;
  const elbow2 = B[`${s}Elbow`], wrist2 = B[`${s}Wrist`];
  const elbow = [elbow2[0], elbow2[1], limbZ(elbow2[0], elbow2[1], limbRadius.Elbow, sh[2])];
  const wrist = [wrist2[0], wrist2[1], limbZ(wrist2[0], wrist2[1], limbRadius.Wrist, elbow[2])];
  J(`${side}Shoulder`, [neck[0] + (sh[0] - neck[0]) * 0.18, neck[1] - 0.02, sh[2]], "Spine2");
  J(`${side}Arm`, sh, `${side}Shoulder`);
  J(`${side}ForeArm`, elbow, `${side}Arm`);
  J(`${side}Hand`, wrist, `${side}ForeArm`);
  const hip2 = B[`${s}Hip`], knee2 = B[`${s}Knee`], ankle2 = B[`${s}Ankle`];
  const hipJ = [hip2[0] * 0.85 + hipMid2[0] * 0.15, hip2[1], hipZ];
  const clampZ = (z) => (Math.abs(z - hipZ) < 0.25 ? z : hipZ);
  const knee = [knee2[0], knee2[1], clampZ(limbZ(knee2[0], knee2[1], limbRadius.Knee, hipZ))];
  const ankle = [ankle2[0], Math.max(ankle2[1], 0.07), clampZ(limbZ(ankle2[0], ankle2[1], limbRadius.Ankle, knee[2]))];
  J(`${side}UpLeg`, hipJ, "Hips");
  J(`${side}Leg`, knee, `${side}UpLeg`);
  J(`${side}Foot`, ankle, `${side}Leg`);
  J(`${side}ToeBase`, [ankle[0], 0.025, ankle[2] + 0.11], `${side}Foot`);
}
// Bone segments used for weighting (bone → [from, to]) and seed radii.
const tips = {
  Hips: joints.Spine.pos, Spine: joints.Spine1.pos, Spine1: joints.Spine2.pos, Spine2: joints.Neck.pos, Neck: joints.Head.pos, Head: headTop,
};
for (const side of ["Left", "Right"]) {
  Object.assign(tips, {
    [`${side}Shoulder`]: joints[`${side}Arm`].pos, [`${side}Arm`]: joints[`${side}ForeArm`].pos, [`${side}ForeArm`]: joints[`${side}Hand`].pos,
    [`${side}Hand`]: add(joints[`${side}Hand`].pos, mul(norm(sub(joints[`${side}Hand`].pos, joints[`${side}ForeArm`].pos)), 0.09)),
    [`${side}UpLeg`]: joints[`${side}Leg`].pos, [`${side}Leg`]: joints[`${side}Foot`].pos, [`${side}Foot`]: joints[`${side}ToeBase`].pos,
  });
}
const seedR = (name) =>
  /Hips|Spine/.test(name) ? 0.2 : name === "Head" ? 0.13 : name === "Neck" ? 0.07 : /Shoulder|Arm$/.test(name) ? 0.07 : /ForeArm|Hand/.test(name) ? 0.06
    : /UpLeg/.test(name) ? 0.11 : 0.08;
const boneNames = Object.keys(tips);
const boneIdx = Object.fromEntries(boneNames.map((n, i) => [n, i]));
const NB = boneNames.length;

function segDist(p, a, b) {
  const ab = sub(b, a), ap = sub(p, a);
  const t = Math.max(0, Math.min(1, (ap[0] * ab[0] + ap[1] * ab[1] + ap[2] * ab[2]) / (ab[0] ** 2 + ab[1] ** 2 + ab[2] ** 2 || 1)));
  return Math.hypot(ap[0] - ab[0] * t, ap[1] - ab[1] * t, ap[2] - ab[2] * t);
}
// Euclidean distance of every welded vertex to every bone segment.
const dE = new Float32Array(N * NB);
for (let v = 0; v < N; v++) {
  const p = [wpos[v * 3], wpos[v * 3 + 1], wpos[v * 3 + 2]];
  for (let b = 0; b < NB; b++) dE[v * NB + b] = segDist(p, joints[boneNames[b]].pos, tips[boneNames[b]]);
}
// Seeds: each vertex seeds at most the one bone it's relatively closest to.
const seedOf = new Int16Array(N).fill(-1);
for (let v = 0; v < N; v++) {
  let best = -1, bestR = 1;
  for (let b = 0; b < NB; b++) { const r = dE[v * NB + b] / seedR(boneNames[b]); if (r < bestR) { bestR = r; best = b; } }
  seedOf[v] = best;
}
// Geodesic distance from each bone's seeds (multi-source Dijkstra, capped).
const G_MAX = 0.6;
const dG = new Float32Array(N * NB).fill(Infinity);
{
  const heapV = new Int32Array(deg[N] + N), heapD = new Float32Array(deg[N] + N);
  for (let b = 0; b < NB; b++) {
    let n = 0;
    const push = (v, d) => { let i = n++; while (i > 0) { const p = (i - 1) >> 1; if (heapD[p] <= d) break; heapV[i] = heapV[p]; heapD[i] = heapD[p]; i = p; } heapV[i] = v; heapD[i] = d; };
    const pop = () => { const v = heapV[0], d = heapD[0], lv = heapV[--n], ld = heapD[n]; let i = 0;
      for (;;) { let c = 2 * i + 1; if (c >= n) break; if (c + 1 < n && heapD[c + 1] < heapD[c]) c++; if (heapD[c] >= ld) break; heapV[i] = heapV[c]; heapD[i] = heapD[c]; i = c; }
      heapV[i] = lv; heapD[i] = ld; return [v, d]; };
    for (let v = 0; v < N; v++) if (seedOf[v] === b) { dG[v * NB + b] = 0; push(v, 0); }
    while (n) {
      const [v, d] = pop();
      if (d > dG[v * NB + b] || d > G_MAX) continue;
      for (let e = deg[v]; e < deg[v + 1]; e++) {
        const u = adj[e], nd = d + adjLen[e];
        if (nd < dG[u * NB + b]) { dG[u * NB + b] = nd; push(u, nd); }
      }
    }
  }
}
// Weights.
const legBones = boneNames.map((n, i) => (/UpLeg|Leg$|Foot/.test(n) ? i : -1)).filter((i) => i >= 0);
const armBones = new Set(boneNames.map((n, i) => (/Shoulder|Arm|Hand/.test(n) ? i : -1)).filter((i) => i >= 0));
const hipsY = hips[1];
const W = new Float32Array(N * NB);
for (let v = 0; v < N; v++) {
  const reachable = [];
  for (let b = 0; b < NB; b++) if (dG[v * NB + b] <= 1.6 * dE[v * NB + b] + 0.04) reachable.push(b);
  let cand = reachable.length ? reachable : boneNames.map((_, b) => b); // unconnected bits (loose hair, jewellery): nearest bones
  // Lower-body clothing (skirts, gowns) follows the legs even where no leg is modelled inside.
  if (wpos[v * 3 + 1] < hipsY && !(seedOf[v] >= 0 && armBones.has(seedOf[v]))) cand = [...new Set([...cand.filter((b) => !armBones.has(b)), ...legBones, boneIdx.Hips])];
  for (const b of cand) { const d = Math.max(dE[v * NB + b], 0.005); W[v * NB + b] = 1 / (d * d * d) ** 2; } // sharp falloff: joints blend only near the joint
}
// Smooth over the surface, then keep the 4 strongest influences.
{
  const tmp = new Float32Array(W.length);
  const normalize = (arr) => { for (let v = 0; v < N; v++) { let s = 0; for (let b = 0; b < NB; b++) s += arr[v * NB + b]; if (s > 0) for (let b = 0; b < NB; b++) arr[v * NB + b] /= s; } };
  normalize(W);
  for (let it = 0; it < 3; it++) {
    for (let v = 0; v < N; v++) {
      const n0 = deg[v + 1] - deg[v];
      for (let b = 0; b < NB; b++) {
        let s = W[v * NB + b] * 2;
        for (let e = deg[v]; e < deg[v + 1]; e++) s += W[adj[e] * NB + b];
        tmp[v * NB + b] = s / (n0 + 2);
      }
    }
    W.set(tmp);
  }
}
const J4 = new Uint8Array(N * 4), W4 = new Float32Array(N * 4);
for (let v = 0; v < N; v++) {
  const order = boneNames.map((_, b) => b).sort((a, b) => W[v * NB + b] - W[v * NB + a]).slice(0, 4);
  let s = 0;
  for (const b of order) s += W[v * NB + b];
  order.forEach((b, k) => { J4[v * 4 + k] = b; W4[v * 4 + k] = s > 0 ? W[v * NB + b] / s : k === 0 ? 1 : 0; });
}

// ---------------------------------------------------------------------------------------------
// Write skeleton + skin.
const nodes = {};
for (const name of Object.keys(joints)) {
  const j = joints[name], parent = j.parent ? joints[j.parent].pos : [0, 0, 0];
  nodes[name] = doc.createNode(name).setTranslation(sub(j.pos, parent));
}
for (const name of Object.keys(joints)) {
  const parent = joints[name].parent;
  if (parent) nodes[parent].addChild(nodes[name]);
}
scene.addChild(nodes.Hips);
// Skin joint order = boneNames (weighting order); ToeBase joints are leaves without weights.
const skinJoints = [...boneNames, ...Object.keys(joints).filter((n) => !(n in tips))];
const skin = doc.createSkin("avatar-skin").setSkeleton(nodes.Hips);
const ibm = new Float32Array(skinJoints.length * 16);
skinJoints.forEach((name, i) => {
  skin.addJoint(nodes[name]);
  const p = joints[name].pos;
  ibm.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -p[0], -p[1], -p[2], 1], i * 16);
});
const buffer = root.listBuffers()[0];
skin.setInverseBindMatrices(doc.createAccessor("ibm").setType("MAT4").setArray(ibm).setBuffer(buffer));

const faceMorphs = args["no-face"] ? null : buildFaceMorphs({ doc, mesh, prims, F, head, buffer, scene, frontZ: (x, y) => hitsAt(x, y)[0] });
for (const p of [...mesh.listPrimitives(), ...(faceMorphs?.mesh?.listPrimitives() ?? [])]) {
  const P = p.getAttribute("POSITION"), n = P.getCount(), a = P.getArray();
  const j4 = new Uint8Array(n * 4), w4 = new Float32Array(n * 4);
  // Map each vertex back to its welded id by position (primitives may have been split for the face).
  const key = (i) => `${Math.round(a[i * 3] * 1e5)},${Math.round(a[i * 3 + 1] * 1e5)},${Math.round(a[i * 3 + 2] * 1e5)}`;
  for (let i = 0; i < n; i++) {
    const v = welded.get(key(i));
    if (v === undefined) { j4[i * 4] = boneIdx.Head; w4[i * 4] = 1; continue; } // generated mouth interior / teeth
    for (let k = 0; k < 4; k++) { j4[i * 4 + k] = J4[v * 4 + k]; w4[i * 4 + k] = W4[v * 4 + k]; }
  }
  p.setAttribute("JOINTS_0", doc.createAccessor().setType("VEC4").setArray(j4).setBuffer(buffer));
  p.setAttribute("WEIGHTS_0", doc.createAccessor().setType("VEC4").setArray(w4).setBuffer(buffer));
}
meshNode.setSkin(skin);
if (faceMorphs?.node) faceMorphs.node.setSkin(skin);
mesh.setExtras({ ...mesh.getExtras(), rig: { version: 1, joints: Object.fromEntries(Object.entries(joints).map(([k, j]) => [k, j.pos.map((x) => +x.toFixed(4))])) } });

if (args["debug-weights"]) {
  const { writeFileSync } = await import("node:fs");
  writeFileSync(args["debug-weights"], JSON.stringify({ joints, boneNames, seeds: Array.from(seedOf).filter((s) => s >= 0).length }));
}

await doc.transform(prune(), meshopt({ encoder: MeshoptEncoder, level: "medium", quantizeTexcoord: 14, quantizeNormal: 10 }));
await io.write(args.out, doc);
console.log(JSON.stringify({ out: args.out, joints: Object.keys(joints).length, vertices: V, welded: N, morphs: faceMorphs?.names.length ?? 0, seamTriangles: faceMorphs?.seamTriangles ?? 0, faceVertices: faceMorphs?.vertices ?? 0, bytes: statSync(args.out).size }));
