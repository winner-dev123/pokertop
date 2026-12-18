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
 * Skin weights: the surface is split into regions (body, each upper arm, each forearm + hand) by
 * geodesic Voronoi from seeds classified by distance and surface normals (chest skin inside the
 * shoulder joints is always torso), because generated and scanned characters are one fused shell
 * (hands welded to the skirt or thigh, a hand to the cheek, an inner arm to the torso). Upper-body vertices are
 * weighted to nearby bones of their own region by distance; lower-body vertices get structured leg
 * weights, with loose skirts blending from the hips to the shins so they drape over the lap when
 * seated. The surface is cut along region borders away from the shoulders and elbows, and the
 * openings are capped (coloured from the surface a few vertices in from the crease, which textures
 * often paint dark), so an arm reaching for the table leaves the body cleanly.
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
    [`${side}Hand`]: add(joints[`${side}Hand`].pos, mul(norm(sub(joints[`${side}Hand`].pos, joints[`${side}ForeArm`].pos)), 0.16)),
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
//
// Generated characters are one fused surface: hands are welded to the skirt or hips, a raised hand to
// the hair, the inner arm to the torso. Pure distance weighting makes everything near a hand follow
// it, so reaching for the table drags sheets of fabric along. Instead every vertex is first assigned
// to a region — left arm, right arm or body — by geodesic Voronoi from conservative seeds (inside an
// arm "tube" vs well away from both arms); each region is weighted only to its own bones, smoothing
// doesn't cross region borders, and the surface is cut along the borders (except around the
// shoulders) when the primitives are written, so a lifted hand leaves the skirt cleanly.
//
// Below the hips, body vertices get structured leg weights instead of distance weights: skin close to
// a leg follows it (hip → thigh → knee → shin → foot blends along the leg), while loose fabric further
// out blends from the hips at the waist to the shin at knee height. Seated, the shin bones translate
// forward by a thigh length and the hips drop by about the same, so that blend lays wide skirts and
// gowns across the lap and lets them hang from the knees, instead of rotating a 50 cm gown panel
// rigidly with the thigh (which would flip its front up through the torso).
const BODY = 0, ARM_L = 1, ARM_R = 2;
const hipsY = hips[1];
const SIDE_NAME = { [ARM_L]: "Left", [ARM_R]: "Right" };
const limbKind = (name) => (/(Left|Right)Hand$/.test(name) ? "Hand" : /(Left|Right)ForeArm$/.test(name) ? "ForeArm" : /(Left|Right)Arm$/.test(name) ? "Arm" : null);
const regionOfBone = boneNames.map((n) => (limbKind(n) ? (n.startsWith("Left") ? ARM_L : ARM_R) : BODY));
const TUBE = { Arm: 0.07, ForeArm: 0.06, Hand: 0.06 }; // arm seeds: vertices this close to the bone
const BODY_SEED_DIST = 0.2; // body seeds: vertices at least this far from both arms
const LOW_BODY_SEED_DIST = 0.065; // … or this far, below the waist
const ISLAND_MAX = 800; // region islands up to this many vertices are merged into their surroundings
const CHEST_INSET = 0.06; // upper-body vertices this far inside a shoulder joint are torso, not arm
const SHOULDER_R = 0.11; // around each shoulder joint regions blend instead of being cut
const shoulderJoint = { [ARM_L]: joints.LeftArm.pos, [ARM_R]: joints.RightArm.pos };
const vdist = (v, p) => Math.hypot(wpos[v * 3] - p[0], wpos[v * 3 + 1] - p[1], wpos[v * 3 + 2] - p[2]);
/** Near the shoulder joint and closest to the upper arm (a hand raised to the face doesn't count). */
const nearShoulder = (v, side) => {
  if (vdist(v, shoulderJoint[side]) >= SHOULDER_R) return false;
  const nm = SIDE_NAME[side], up = dE[v * NB + boneIdx[`${nm}Arm`]];
  return up <= dE[v * NB + boneIdx[`${nm}ForeArm`]] && up <= dE[v * NB + boneIdx[`${nm}Hand`]];
};
const region = new Int8Array(N).fill(-1);
{
  const armDist = (v, side) => { let m = Infinity; for (let b = 0; b < NB; b++) if (regionOfBone[b] === side) m = Math.min(m, dE[v * NB + b]); return m; };
  const dist = new Float32Array(N).fill(Infinity);
  const heapV = new Int32Array(deg[N] + N), heapD = new Float32Array(deg[N] + N);
  let n = 0;
  const push = (v, d) => { let i = n++; while (i > 0) { const p = (i - 1) >> 1; if (heapD[p] <= d) break; heapV[i] = heapV[p]; heapD[i] = heapD[p]; i = p; } heapV[i] = v; heapD[i] = d; };
  const pop = () => { const v = heapV[0], d = heapD[0], lv = heapV[--n], ld = heapD[n]; let i = 0;
    for (;;) { let c = 2 * i + 1; if (c >= n) break; if (c + 1 < n && heapD[c + 1] < heapD[c]) c++; if (heapD[c] >= ld) break; heapV[i] = heapV[c]; heapD[i] = heapD[c]; i = c; }
    heapV[i] = lv; heapD[i] = ld; return [v, d]; };
  // Vertex normals (area-weighted) tell an arm's own skin (facing away from the arm bone) from torso or
  // skirt surface it was fused against (facing towards the bone).
  const vn = new Float32Array(N * 3);
  for (let t = 0; t < tris.length; t += 3) {
    const A = tris[t] * 3, Bv = tris[t + 1] * 3, C = tris[t + 2] * 3;
    const e1 = [wpos[Bv] - wpos[A], wpos[Bv + 1] - wpos[A + 1], wpos[Bv + 2] - wpos[A + 2]], e2 = [wpos[C] - wpos[A], wpos[C + 1] - wpos[A + 1], wpos[C + 2] - wpos[A + 2]];
    const fn = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    for (const q of [A, Bv, C]) for (let c = 0; c < 3; c++) vn[q + c] += fn[c];
  }
  /** Cosine between the normal and the direction from bone b's axis to the vertex. */
  const facing = (v, b) => {
    const p = [wpos[v * 3], wpos[v * 3 + 1], wpos[v * 3 + 2]], A = joints[boneNames[b]].pos, ab = sub(tips[boneNames[b]], A), ap = sub(p, A);
    const t = Math.max(0, Math.min(1, (ap[0] * ab[0] + ap[1] * ab[1] + ap[2] * ab[2]) / (ab[0] ** 2 + ab[1] ** 2 + ab[2] ** 2 || 1)));
    const r = norm(sub(ap, mul(ab, t))), nv = norm([vn[v * 3], vn[v * 3 + 1], vn[v * 3 + 2]]);
    return r[0] * nv[0] + r[1] * nv[1] + r[2] * nv[2];
  };
  // Chest skin inside the shoulder joint is close to the upper-arm bone and faces away from it, like
  // arm skin, but it belongs to the torso: reaching forward would otherwise tear the shirt front.
  const onChest = (v, side) => {
    const J = shoulderJoint[side];
    return Math.abs(wpos[v * 3]) < Math.abs(J[0]) - CHEST_INSET && wpos[v * 3 + 1] > J[1] - 0.3;
  };
  for (let v = 0; v < N; v++) {
    let near = -1;
    for (let b = 0; b < NB; b++) if (regionOfBone[b] !== BODY && (near < 0 || dE[v * NB + b] < dE[v * NB + near])) near = b;
    const d = dE[v * NB + near], k = limbKind(boneNames[near]);
    if (k === "Arm" && onChest(v, regionOfBone[near])) region[v] = BODY;
    else if (d <= TUBE[k] && facing(v, near) > 0.2) region[v] = regionOfBone[near];
    else if (d >= BODY_SEED_DIST || (d < 0.09 && facing(v, near) < -0.2)) region[v] = BODY;
    else if (wpos[v * 3 + 1] < hipsY + 0.03 && d >= LOW_BODY_SEED_DIST) region[v] = BODY; // below the waist a hand keeps only what is at it
    if (region[v] >= 0) { dist[v] = 0; push(v, 0); }
  }
  while (n) {
    const [v, d] = pop();
    if (d > dist[v]) continue;
    for (let e = deg[v]; e < deg[v + 1]; e++) {
      const u = adj[e], nd = d + adjLen[e];
      if (nd < dist[u]) { dist[u] = nd; region[u] = region[v]; push(u, nd); }
    }
  }
  for (let v = 0; v < N; v++) if (region[v] < 0) { // pieces with no seed: nearest region by distance
    const l = armDist(v, ARM_L), r = armDist(v, ARM_R);
    region[v] = Math.min(l, r) > 0.1 ? BODY : l < r ? ARM_L : ARM_R;
  }
  // Small islands of one region inside another (a scrap of skirt riding on a hand) join their surroundings.
  for (let pass = 0; pass < 2; pass++) {
    const comp = new Int32Array(N).fill(-1), comps = [];
    for (let v0 = 0; v0 < N; v0++) {
      if (comp[v0] >= 0) continue;
      const id = comps.length, list = [v0], border = new Map();
      comp[v0] = id;
      for (let q = 0; q < list.length; q++) {
        const v = list[q];
        for (let e = deg[v]; e < deg[v + 1]; e++) {
          const u = adj[e];
          if (region[u] !== region[v0]) { border.set(region[u], (border.get(region[u]) ?? 0) + 1); continue; }
          if (comp[u] < 0) { comp[u] = id; list.push(u); }
        }
      }
      comps.push({ list, border, reg: region[v0] });
    }
    const largest = {};
    for (const c of comps) if (!largest[c.reg] || c.list.length > largest[c.reg].list.length) largest[c.reg] = c;
    for (const c of comps) {
      if (c === largest[c.reg] || c.list.length > ISLAND_MAX || !c.border.size) continue;
      const to = [...c.border].sort((x, y) => y[1] - x[1])[0][0];
      for (const v of c.list) region[v] = to;
    }
  }
}
// Cut labels: body, upper arms (1, 2) and forearm+hand (3, 4). A forearm folded against the upper arm
// (a hand raised to the face) is cut from it away from the elbow, like an arm fused to the waist.
const ELBOW_R = 0.09;
const elbowJoint = { [ARM_L]: joints.LeftForeArm.pos, [ARM_R]: joints.RightForeArm.pos };
const nearElbow = (v, side) => vdist(v, elbowJoint[side]) < ELBOW_R;
const cutReg = new Int8Array(N);
for (let v = 0; v < N; v++) {
  const side = region[v];
  if (side === BODY) continue;
  const nm = SIDE_NAME[side];
  cutReg[v] = side + (Math.min(dE[v * NB + boneIdx[`${nm}ForeArm`]], dE[v * NB + boneIdx[`${nm}Hand`]]) < dE[v * NB + boneIdx[`${nm}Arm`]] ? 2 : 0);
}
const sideOfCut = (l) => (l === BODY ? BODY : ((l - 1) % 2) + 1);
/** Whether vertex v sits in a joint zone where labels la and lb stay connected (shoulder, elbow). */
const jointZone = (v, la, lb) => {
  if (la === lb) return true;
  if (la === BODY || lb === BODY) return nearShoulder(v, sideOfCut(la === BODY ? lb : la));
  return sideOfCut(la) === sideOfCut(lb) && nearElbow(v, sideOfCut(la));
};
const legBones = boneNames.map((n, i) => (/UpLeg|Leg$|Foot/.test(n) ? i : -1)).filter((i) => i >= 0);
const smoothstep = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
// Leg chains: hip → knee → ankle → toe, with arc length at each joint.
const legChain = Object.fromEntries(["Left", "Right"].map((side) => {
  const pts = [joints[`${side}UpLeg`].pos, joints[`${side}Leg`].pos, joints[`${side}Foot`].pos, joints[`${side}ToeBase`].pos];
  const at = [0]; for (let i = 1; i < pts.length; i++) at.push(at[i - 1] + Math.hypot(...sub(pts[i], pts[i - 1])));
  return [side, { pts, at }];
}));
/** Closest point on a leg chain: distance and arc length. */
function onLeg(p, { pts, at }) {
  let best = { d: Infinity, a: 0 };
  for (let i = 0; i + 1 < pts.length; i++) {
    const ab = sub(pts[i + 1], pts[i]), ap = sub(p, pts[i]), l2 = ab[0] ** 2 + ab[1] ** 2 + ab[2] ** 2 || 1;
    const t = Math.max(0, Math.min(1, (ap[0] * ab[0] + ap[1] * ab[1] + ap[2] * ab[2]) / l2));
    const d = Math.hypot(ap[0] - ab[0] * t, ap[1] - ab[1] * t, ap[2] - ab[2] * t);
    if (d < best.d) best = { d, a: at[i] + (at[i + 1] - at[i]) * t };
  }
  return best;
}
const W = new Float32Array(N * NB);
for (let v = 0; v < N; v++) {
  const reg = region[v], p = [wpos[v * 3], wpos[v * 3 + 1], wpos[v * 3 + 2]];
  if (reg === BODY && p[1] < hipsY) {
    // Structured lower-body weights.
    const sides = ["Left", "Right"].map((side) => ({ side, ...onLeg(p, legChain[side]) }));
    const sw = sides.map((s) => 1 / (s.d ** 4 + 1e-8)), swSum = sw[0] + sw[1];
    sides.forEach((s, k) => {
      const { at } = legChain[s.side], L1 = at[1], L2 = at[2];
      const h = 1 - smoothstep(0, 0.14, s.a), kn = smoothstep(L1 - 0.06, L1 + 0.06, s.a), ft = smoothstep(L2 - 0.02, L2 + 0.03, s.a);
      const tau = Math.max(0, Math.min(1, s.a / L1));
      const far = smoothstep(0.11, 0.2, s.d), f = sw[k] / swSum;
      const add = (name, w) => { W[v * NB + boneIdx[name]] += f * w; };
      add("Hips", (1 - far) * h + far * (1 - tau));
      add(`${s.side}UpLeg`, (1 - far) * (1 - h) * (1 - kn));
      add(`${s.side}Leg`, (1 - far) * (1 - h) * kn * (1 - ft) + far * tau);
      add(`${s.side}Foot`, (1 - far) * (1 - h) * kn * ft);
    });
    continue;
  }
  const allowed = (b) => {
    const r = regionOfBone[b], name = boneNames[b];
    if (reg === BODY) {
      if (r !== BODY) return /Arm$/.test(name) && !/ForeArm/.test(name) && nearShoulder(v, r); // shoulder cap only
      return !legBones.includes(b);
    }
    const lower = cutReg[v] > 2, elbow = nearElbow(v, reg);
    if (r === reg) return elbow || (limbKind(name) === "Arm") !== lower;
    return (name === `${SIDE_NAME[reg]}Shoulder` && (!lower || elbow)) || (/Spine2|Neck/.test(name) && nearShoulder(v, reg));
  };
  const reachable = [];
  for (let b = 0; b < NB; b++) if (allowed(b) && dG[v * NB + b] <= 1.6 * dE[v * NB + b] + 0.04) reachable.push(b);
  let cand = reachable;
  if (!cand.length) { // unconnected bits (loose hair, jewellery): nearest allowed bones
    cand = boneNames.map((_, b) => b).filter(allowed);
  }
  for (const b of cand) { const d = Math.max(dE[v * NB + b], 0.005); W[v * NB + b] = 1 / (d * d * d) ** 2; } // sharp falloff: joints blend only near the joint
}
// Smooth over the surface (within a region; across regions only around the shoulders), then keep the 4 strongest influences.
const linked = (a, b) => jointZone(a, cutReg[a], cutReg[b]);
{
  const tmp = new Float32Array(W.length);
  const normalize = (arr) => { for (let v = 0; v < N; v++) { let s = 0; for (let b = 0; b < NB; b++) s += arr[v * NB + b]; if (s > 0) for (let b = 0; b < NB; b++) arr[v * NB + b] /= s; } };
  normalize(W);
  for (let it = 0; it < 3; it++) {
    for (let v = 0; v < N; v++) {
      let n0 = 2;
      for (let b = 0; b < NB; b++) tmp[v * NB + b] = W[v * NB + b] * 2;
      for (let e = deg[v]; e < deg[v + 1]; e++) {
        const u = adj[e];
        if (!linked(v, u)) continue;
        n0++;
        for (let b = 0; b < NB; b++) tmp[v * NB + b] += W[u * NB + b];
      }
      for (let b = 0; b < NB; b++) tmp[v * NB + b] /= n0;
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
// Write weights, cutting the surface along arm/body region borders (away from the shoulders): each
// border triangle stays with the region most of its corners belong to, and its other corners get
// duplicate vertices weighted like the neighbouring vertex of that region. The openings a cut leaves
// (where a hand or forearm was fused to the skirt or waist) are capped on both sides with triangles
// coloured from the rim. In the rest pose duplicates and caps coincide with the original surface, so
// nothing changes visually; posed, the hand leaves the skirt cleanly.
/** Ear-clipping triangulation of a simple polygon (2D points); triangles keep the polygon's winding. */
function earClip(P2) {
  const cross = (a, b, c) => (P2[b][0] - P2[a][0]) * (P2[c][1] - P2[a][1]) - (P2[b][1] - P2[a][1]) * (P2[c][0] - P2[a][0]);
  let area = 0;
  for (let i = 0; i < P2.length; i++) { const j = (i + 1) % P2.length; area += P2[i][0] * P2[j][1] - P2[j][0] * P2[i][1]; }
  const sgn = area < 0 ? -1 : 1;
  const inTri = (p, a, b, c) => { const s1 = cross(a, b, p) * sgn, s2 = cross(b, c, p) * sgn, s3 = cross(c, a, p) * sgn; return s1 > 0 && s2 > 0 && s3 > 0; };
  let ring = P2.map((_, i) => i);
  const out = [];
  while (ring.length > 3) {
    let clipped = false;
    for (let k = 0; k < ring.length; k++) {
      const a = ring[(k + ring.length - 1) % ring.length], b = ring[k], c = ring[(k + 1) % ring.length];
      if (cross(a, b, c) * sgn <= 1e-14) continue;
      if (ring.some((j) => j !== a && j !== b && j !== c && inTri(j, a, b, c))) continue;
      out.push([a, b, c]);
      ring.splice(k, 1);
      clipped = true;
      break;
    }
    if (!clipped) { for (let k = 1; k + 1 < ring.length; k++) out.push([ring[0], ring[k], ring[k + 1]]); ring = []; }
  }
  if (ring.length === 3) out.push(ring);
  return out;
}
let cutTriangles = 0, cutVertices = 0, capTriangles = 0;
for (const p of [...mesh.listPrimitives(), ...(faceMorphs?.mesh?.listPrimitives() ?? [])]) {
  const P = p.getAttribute("POSITION"), n = P.getCount(), a = P.getArray();
  // Map each vertex back to its welded id by position (primitives may have been split for the face).
  const key = (i) => `${Math.round(a[i * 3] * 1e5)},${Math.round(a[i * 3 + 1] * 1e5)},${Math.round(a[i * 3 + 2] * 1e5)}`;
  const vid = new Int32Array(n);
  for (let i = 0; i < n; i++) vid[i] = welded.get(key(i)) ?? -1; // -1: generated mouth interior / teeth
  const regOf = (i) => (vid[i] < 0 ? BODY : cutReg[vid[i]]);
  const idx = Array.from(p.getIndices().getArray());
  /** Added vertices: attribute source (original index), weight source (welded id), region, optional UV source. */
  const added = [], dupOf = new Map();
  const srcOf = (i) => (i < n ? i : added[i - n].src);
  const regAfter = (i) => (i < n ? regOf(i) : added[i - n].reg);
  const wOf = (i) => (i < n ? vid[i] : added[i - n].w);
  for (let t = 0; t < idx.length; t += 3) {
    const r = [regOf(idx[t]), regOf(idx[t + 1]), regOf(idx[t + 2])];
    if (r[0] === r[1] && r[1] === r[2]) continue;
    const pairs = [[r[0], r[1]], [r[1], r[2]], [r[0], r[2]]].filter(([x, y]) => x !== y);
    if (pairs.every(([x, y]) => [0, 1, 2].some((k) => vid[idx[t + k]] >= 0 && jointZone(vid[idx[t + k]], x, y)))) continue;
    const m = r[0] === r[1] || r[0] === r[2] ? r[0] : r[1] === r[2] ? r[1] : BODY;
    cutTriangles++;
    for (let k = 0; k < 3; k++) {
      if (r[k] === m) continue;
      const i = idx[t + k], dk = i * 8 + m;
      let ni = dupOf.get(dk);
      if (ni === undefined) {
        let src = -1, bd = Infinity;
        if (vid[i] >= 0) for (let e = deg[vid[i]]; e < deg[vid[i] + 1]; e++) if (cutReg[adj[e]] === m && adjLen[e] < bd) { bd = adjLen[e]; src = adj[e]; }
        if (src < 0) src = vid[idx[t + r.indexOf(m)]];
        ni = n + added.length;
        added.push({ src: i, w: src, reg: m });
        dupOf.set(dk, ni);
      }
      idx[t + k] = ni;
    }
  }
  cutVertices += added.length;
  if (added.length) {
    // Cap the openings: boundary edges between vertices on the cut, chained into loops.
    const onCut = new Set();
    for (const d of added) if (vid[d.src] >= 0) onCut.add(vid[d.src]);
    const tid = (i) => (vid[srcOf(i)] < 0 ? -1 : vid[srcOf(i)] * 8 + regAfter(i));
    // Caps take their colour from a few vertices inside the surface, not from the rim: where a hand
    // touched the body, AI textures paint a dark contact shadow right at the crease.
    const localOf = new Map();
    for (let i = 0; i < n; i++) if (vid[i] >= 0 && !localOf.has(vid[i])) localOf.set(vid[i], i);
    const inwardUv = (i) => {
      const w0 = vid[srcOf(i)], label = regAfter(i);
      if (w0 < 0) return srcOf(i);
      let cur = w0;
      const seen = new Set([w0]);
      for (let step = 0; step < 6; step++) {
        let best = -1, bestD = -1;
        for (let e = deg[cur]; e < deg[cur + 1]; e++) {
          const u = adj[e];
          if (cutReg[u] !== label || seen.has(u) || onCut.has(u)) continue;
          const d = vdist(u, [wpos[w0 * 3], wpos[w0 * 3 + 1], wpos[w0 * 3 + 2]]);
          if (d > bestD) { bestD = d; best = u; }
        }
        if (best < 0) break;
        seen.add(best);
        cur = best;
      }
      return localOf.get(cur) ?? srcOf(i);
    };
    const count = new Map(), next = new Map(), idxOfTid = new Map();
    for (let t = 0; t < idx.length; t += 3) for (let e = 0; e < 3; e++) {
      const ia = idx[t + e], ib = idx[t + ((e + 1) % 3)], ta = tid(ia), tb = tid(ib);
      if (ta < 0 || tb < 0 || !onCut.has(ta >> 3) || !onCut.has(tb >> 3)) continue;
      const k = ta < tb ? `${ta},${tb}` : `${tb},${ta}`;
      count.set(k, (count.get(k) ?? 0) + 1);
    }
    for (let t = 0; t < idx.length; t += 3) for (let e = 0; e < 3; e++) {
      const ia = idx[t + e], ib = idx[t + ((e + 1) % 3)], ta = tid(ia), tb = tid(ib);
      if (ta < 0 || tb < 0) continue;
      const k = ta < tb ? `${ta},${tb}` : `${tb},${ta}`;
      if (count.get(k) === 1 && !next.has(ta)) { next.set(ta, { to: tb, i: ia }); idxOfTid.set(ta, ia); idxOfTid.set(tb, ib); }
    }
    const used = new Set(), incoming = new Set([...next.values()].map((e) => e.to));
    const starts = [...[...next.keys()].filter((k) => !incoming.has(k)), ...next.keys()]; // open chains (cut stops at a shoulder) from their heads
    for (const start of starts) {
      if (used.has(start)) continue;
      const loop = [];
      let cur = start, closed = false;
      while (loop.length < 4000) {
        const e = next.get(cur);
        if (!e || used.has(cur)) break;
        used.add(cur);
        loop.push(e.i);
        cur = e.to;
        if (cur === start) { closed = true; break; }
      }
      if (!closed && idxOfTid.has(cur) && !used.has(cur)) loop.push(idxOfTid.get(cur));
      if (loop.length < 3 || (!closed && loop.length < 6)) continue; // an open chain is closed across its ends
      loop.reverse(); // caps face the opposite way to the boundary's own triangles
      const pts = loop.map((i) => P.getElement(srcOf(i), [0, 0, 0]));
      const nrm = [0, 0, 0], c = [0, 0, 0];
      pts.forEach((q, k) => { const r2 = pts[(k + 1) % pts.length];
        nrm[0] += (q[1] - r2[1]) * (q[2] + r2[2]); nrm[1] += (q[2] - r2[2]) * (q[0] + r2[0]); nrm[2] += (q[0] - r2[0]) * (q[1] + r2[1]);
        for (let j = 0; j < 3; j++) c[j] += q[j] / pts.length; });
      const nz = norm(nrm), ref = Math.abs(nz[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
      const u = norm([nz[1] * ref[2] - nz[2] * ref[1], nz[2] * ref[0] - nz[0] * ref[2], nz[0] * ref[1] - nz[1] * ref[0]]);
      const w = [nz[1] * u[2] - nz[2] * u[1], nz[2] * u[0] - nz[0] * u[2], nz[0] * u[1] - nz[1] * u[0]];
      const P2 = pts.map((q) => { const d = sub(q, c); return [d[0] * u[0] + d[1] * u[1] + d[2] * u[2], d[0] * w[0] + d[1] * w[1] + d[2] * w[2]]; });
      for (const tri of earClip(P2)) {
        const uvFrom = inwardUv(loop[tri[0]]);
        for (const k of tri) {
          const i = loop[k];
          idx.push(n + added.length);
          added.push({ src: srcOf(i), w: wOf(i), reg: regAfter(i), uvFrom });
        }
        capTriangles++;
      }
    }
  }
  const total = n + added.length;
  const j4 = new Uint8Array(total * 4), w4 = new Float32Array(total * 4);
  const setW = (dst, v) => {
    if (v < 0) { j4[dst * 4] = boneIdx.Head; w4[dst * 4] = 1; return; }
    for (let k = 0; k < 4; k++) { j4[dst * 4 + k] = J4[v * 4 + k]; w4[dst * 4 + k] = W4[v * 4 + k]; }
  };
  for (let i = 0; i < n; i++) setW(i, vid[i]);
  added.forEach((d, k) => setW(n + k, d.w));
  if (added.length) {
    const grow = (acc, uv) => {
      const old = acc.getArray(), size = acc.getElementSize(), arr = new old.constructor(total * size);
      arr.set(old);
      added.forEach((d, k) => { const from = uv && d.uvFrom !== undefined ? d.uvFrom : d.src; for (let c = 0; c < size; c++) arr[(n + k) * size + c] = old[from * size + c]; });
      return acc.clone().setArray(arr);
    };
    for (const sem of p.listSemantics()) p.setAttribute(sem, grow(p.getAttribute(sem), sem.startsWith("TEXCOORD")));
    for (const target of p.listTargets()) for (const sem of target.listSemantics()) target.setAttribute(sem, grow(target.getAttribute(sem), false));
    p.setIndices(p.getIndices().clone().setArray(total > 65535 ? new Uint32Array(idx) : new Uint16Array(idx)));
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
console.log(JSON.stringify({ out: args.out, joints: Object.keys(joints).length, vertices: V, welded: N, morphs: faceMorphs?.names.length ?? 0, cutTriangles, cutVertices, capTriangles, seamTriangles: faceMorphs?.seamTriangles ?? 0, faceVertices: faceMorphs?.vertices ?? 0, bytes: statSync(args.out).size }));
