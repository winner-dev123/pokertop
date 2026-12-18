/**
 * ARKit-named face blendshapes generated from MediaPipe Face Landmarker points (canonical 478-point
 * indices, front-view x/y in model metres). Used by rig-avatar.mjs.
 *
 * AI-generated characters have no separate eyelids, mouth cavity or eyeballs, so every shape is a
 * smooth surface deformation of the painted face: blinks fold the eye opening into the lash line and
 * pull the lid skin over it, jawOpen rotates the chin and stretches the lip seam, smiles lift and widen
 * the mouth corners, etc. Sides follow ARKit: "Left" is the subject's left (+x on these models).
 *
 * The triangles a shape can move are split into their own primitive (own mesh + node) so the morph
 * data only covers the face, not the whole body.
 */

const smooth = (t) => (t <= 0 ? 1 : t >= 1 ? 0 : 1 - t * t * (3 - 2 * t));
const clamp01 = (t) => Math.max(0, Math.min(1, t));

/** Piecewise-linear curve through landmark points, evaluated at x (clamped to the ends). */
function curve(points) {
  const p = [...points].sort((a, b) => a[0] - b[0]);
  return (x) => {
    if (x <= p[0][0]) return p[0][1];
    if (x >= p[p.length - 1][0]) return p[p.length - 1][1];
    for (let i = 1; i < p.length; i++) if (x <= p[i][0]) { const t = (x - p[i - 1][0]) / (p[i][0] - p[i - 1][0]); return p[i - 1][1] + t * (p[i][1] - p[i - 1][1]); }
    return p[p.length - 1][1];
  };
}
function distToPolyline(x, y, pts) {
  let best = Infinity;
  for (let i = 0; i + 1 < pts.length; i++) {
    const [ax, ay] = pts[i], [bx, by] = pts[i + 1], dx = bx - ax, dy = by - ay;
    const t = clamp01(((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1));
    best = Math.min(best, Math.hypot(x - ax - dx * t, y - ay - dy * t));
  }
  return best;
}

const EYE = {
  Right: { outer: 33, inner: 133, upper: [246, 161, 160, 159, 158, 157, 173], lower: [7, 163, 144, 145, 153, 154, 155], brow: [70, 63, 105, 66, 107], cheek: 50, nose: 48 },
  Left: { outer: 263, inner: 362, upper: [466, 388, 387, 386, 385, 384, 398], lower: [249, 390, 373, 374, 380, 381, 382], brow: [300, 293, 334, 296, 336], cheek: 280, nose: 278 },
};

/**
 * @param F landmarks [[x,y]...] (478)
 * @param frontZ (x,y) => z of the front-most surface (or undefined)
 * @returns (x,y,z) => {name: [dx,dy,dz]} for the shapes that move this point
 */
export function faceShapeField(F, frontZ, headPivot) {
  const iod = Math.hypot(F[468][0] - F[473][0], F[468][1] - F[473][1]) || 0.062;
  const s = iod / 0.062; // scale relative to an average adult face
  const mouthR = F[61], mouthL = F[291], mx = (mouthR[0] + mouthL[0]) / 2;
  const lipY = (F[13][1] + F[14][1]) / 2, upperLipTop = F[0][1], lowerLipBottom = F[17][1];
  // Lip seam: midline between the inner lip contours, from inner corner to inner corner.
  const innerU = curve(INNER_UPPER.map((i) => F[i])), innerL = curve(INNER_LOWER.map((i) => F[i]));
  const seam = (x) => (innerU(x) + innerL(x)) / 2;
  const seamX0 = Math.min(F[78][0], F[308][0]), seamX1 = Math.max(F[78][0], F[308][0]);
  const mouthHalfW = Math.abs(mouthL[0] - mouthR[0]) / 2, chinY = F[152][1];
  const faceTop = Math.max(F[10][1], ...EYE.Left.brow.map((i) => F[i][1])) + 0.02 * s;
  const faceHalfW = Math.abs(F[454][0] - F[234][0]) / 2, faceCx = (F[454][0] + F[234][0]) / 2;
  const noseTip = F[1];
  const front = frontZ(noseTip[0], noseTip[1]) ?? headPivot[2] + 0.1;
  const jawPivot = [0, noseTip[1] - 0.005 * s, front - 0.085 * s];

  const eyes = {};
  for (const side of ["Left", "Right"]) {
    const e = EYE[side];
    const U = curve([F[e.outer], ...e.upper.map((i) => F[i]), F[e.inner]]);
    const L = curve([F[e.outer], ...e.lower.map((i) => F[i]), F[e.inner]]);
    const xs = [F[e.outer][0], F[e.inner][0]];
    eyes[side] = { U, L, xc: (xs[0] + xs[1]) / 2, halfW: Math.abs(xs[0] - xs[1]) / 2, brow: e.brow.map((i) => F[i]), cheek: F[e.cheek], nose: F[e.nose], outerBrow: F[e.brow[0]] };
  }

  /** How much of an eye-centred deformation applies laterally (full across the eye, fading past the corners). */
  const eyeLat = (E, x) => smooth((Math.abs(x - E.xc) - E.halfW * 1.05) / (E.halfW * 0.55));
  /** Protects the eye opening from brow/cheek shapes. */
  const aboveLid = (E, x, y) => clamp01((y - E.U(x)) / (0.005 * s));
  const belowLid = (E, x, y) => clamp01((E.L(x) - y) / (0.005 * s));

  function rotX(p, angle) {
    const y = p[1] - jawPivot[1], z = p[2] - jawPivot[2], c = Math.cos(angle), sn = Math.sin(angle);
    return [0, jawPivot[1] + y * c - z * sn, jawPivot[2] + y * sn + z * c]; // positive angle: chin down and back
  }

  const field = (x, y, z) => {
    if (y < chinY - 0.045 * s || y > faceTop + 0.03 * s || Math.abs(x - faceCx) > faceHalfW * 1.15) return null;
    const out = {};
    const put = (name, d, w = 1) => { if (w <= 1e-4 || (Math.abs(d[0]) + Math.abs(d[1]) + Math.abs(d[2])) * w < 2e-5) return; const o = (out[name] ??= [0, 0, 0]); o[0] += d[0] * w; o[1] += d[1] * w; o[2] += d[2] * w; };

    // Jaw: the chin, lower lip and the surface under the chin rotate down around a pivot in front of
    // the ears. Inside the mouth everything below the (cut) lip seam moves fully, so the mouth opens.
    if (z > jawPivot[2] - 0.01) {
      const inMouth = x > seamX0 && x < seamX1;
      const below = seam(Math.min(Math.max(x, seamX0), seamX1)) - y;
      // Inside the mouth the opening tapers towards the corners (an oval, not a slot).
      const u = Math.min(1, Math.abs(x - mx) / ((seamX1 - seamX0) / 2));
      const jawVert = below <= 0 ? 0 : inMouth ? 0.3 + 0.7 * Math.sqrt(1 - u * u) : clamp01(below / (0.0055 * s)) * 0.3;
      const jawLat = smooth((Math.abs(x - mx) - mouthHalfW * 0.85) / (0.04 * s));
      const jawNeck = y < chinY ? smooth((chinY - y) / (0.05 * s)) : 1;
      const jawW = jawVert * jawLat * jawNeck;
      if (jawW > 0) {
        const r = rotX([x, y, z], JAW_ANGLE * jawW);
        put("jawOpen", [0, r[1] - y, r[2] - z]);
        put("jawLeft", [0.004 * s, 0, 0], jawW);
        put("jawRight", [-0.004 * s, 0, 0], jawW);
        put("jawForward", [0, 0, 0.004 * s], jawW);
      }
    }
    // Everything else: front surface of the face only (not the back of the head, inner shells or hair behind).
    const fz = frontZ(x, y);
    if (fz === undefined || z < fz - 0.008) return Object.keys(out).length ? out : null;

    for (const side of ["Left", "Right"]) {
      const E = eyes[side], out1 = side === "Left" ? 1 : -1;
      const lat = eyeLat(E, x);
      if (lat > 0) {
        const U = E.U(x), L = E.L(x), C = L + 0.28 * (U - L), open = Math.max(U - L, 0.0005);
        // Blink: everything between the lids folds onto the lash line; lid skin above slides down over it.
        let dy = 0;
        if (y >= L && y <= U) dy = C - y;
        else if (y > U) dy = (C - U) * smooth((y - U) / (0.013 * s));
        else dy = (C - L) * smooth((L - y) / (0.006 * s));
        put(`eyeBlink${side}`, [0, dy, (y > C ? 0.0012 * s : 0) * smooth(Math.abs(y - C) / (0.012 * s))], lat);
        // Squint: lower lid and cheek rise.
        let sq = 0;
        if (y <= L) sq = 0.4 * open * smooth((L - y) / (0.012 * s));
        else if (y < U) sq = 0.4 * open * (U - y) / open;
        put(`eyeSquint${side}`, [0, sq, 0], lat);
        // Wide: upper lid lifts.
        let wd = 0;
        const mid = (U + L) / 2;
        if (y > U) wd = 0.0016 * s * smooth((y - U) / (0.012 * s));
        else if (y > mid) wd = 0.0016 * s * (y - mid) / Math.max(U - mid, 1e-4);
        put(`eyeWide${side}`, [0, wd, 0], lat);
      }
      // Brows (kept off the eye opening).
      const dBrow = distToPolyline(x, y, E.brow);
      const browW = smooth(dBrow / (0.022 * s)) * aboveLid(E, x, y);
      if (browW > 0) {
        const t = clamp01((x - E.brow[0][0]) / (E.brow[4][0] - E.brow[0][0])); // 0 outer → 1 inner
        put(`browDown${side}`, [-out1 * 0.0015 * s * t, -0.0042 * s, 0.0008 * s], browW);
        put(`browOuterUp${side}`, [0, 0.0055 * s * (1 - t) ** 1.5, 0], browW);
        put("browInnerUp", [0, 0.006 * s * t ** 1.5, 0.0005 * s], browW);
      }
      // Cheek squint (under the eye).
      const cw = smooth(Math.hypot(x - E.cheek[0], y - E.cheek[1]) / (0.025 * s)) * belowLid(E, x, y);
      put(`cheekSquint${side}`, [0, 0.002 * s, 0.001 * s], cw);
      // Nose sneer: nostril wing lifts.
      const nw = smooth(Math.hypot(x - E.nose[0], y - E.nose[1]) / (0.014 * s));
      put(`noseSneer${side}`, [0, 0.0022 * s, 0], nw);

      // Mouth corner shapes.
      const corner = side === "Left" ? mouthL : mouthR;
      const dc = Math.hypot(x - corner[0], (y - corner[1]) * 1.2);
      const cornerW = smooth(dc / (0.026 * s)) * belowLid(E, x, y);
      put(`mouthSmile${side}`, [out1 * 0.003 * s, 0.0055 * s, -0.002 * s], cornerW);
      put(`mouthFrown${side}`, [out1 * 0.0008 * s, -0.004 * s, 0], cornerW);
      put(`mouthStretch${side}`, [out1 * 0.004 * s, -0.0015 * s, -0.001 * s], cornerW);
      put(`mouthDimple${side}`, [out1 * 0.0015 * s, 0, -0.0015 * s], cornerW);
      // Smiling also lifts the cheek.
      const ck = smooth(Math.hypot(x - (corner[0] + out1 * 0.012 * s), y - (corner[1] + 0.018 * s)) / (0.022 * s)) * belowLid(E, x, y);
      put(`mouthSmile${side}`, [0, 0.0022 * s, 0.0015 * s], ck);
      // Half-lip shapes.
      const sideW = clamp01(0.5 + out1 * (x - mx) / (mouthHalfW * 0.8));
      const lipBand = smooth(Math.abs(x - mx) / (mouthHalfW * 1.3)) * sideW;
      if (y > lipY) put(`mouthUpperUp${side}`, [0, 0.0022 * s, 0.0005 * s], lipBand * smooth((y - upperLipTop) / (0.008 * s)));
      else put(`mouthLowerDown${side}`, [0, -0.0022 * s, 0.0003 * s], lipBand * smooth((lowerLipBottom - y) / (0.008 * s)));
      put(`mouthPress${side}`, [0, (lipY - y) * 0.15, 0], lipBand * smooth(Math.abs(y - lipY) / (0.008 * s)));
    }

    // Whole-mouth shapes inside the lip ellipse.
    const ex = (x - mx) / (mouthHalfW * 1.15), ey = (y - lipY) / ((upperLipTop - lowerLipBottom) / 2 + 0.003 * s);
    const lipsW = smooth(Math.hypot(ex, ey) - 0.6);
    if (lipsW > 0) {
      put("mouthPucker", [-(x - mx) * 0.35, 0, 0.0055 * s], lipsW);
      put("mouthFunnel", [-(x - mx) * 0.2, (y - lipY) * 0.35, 0.004 * s], lipsW);
      put("mouthLeft", [0.0045 * s, 0, 0], lipsW);
      put("mouthRight", [-0.0045 * s, 0, 0], lipsW);
      put("mouthRollUpper", [0, y > lipY ? -0.0015 * s : 0, -0.0012 * s], lipsW * (y > lipY ? 1 : 0));
      put("mouthRollLower", [0, y < lipY ? 0.0015 * s : 0, -0.0012 * s], lipsW * (y < lipY ? 1 : 0));
      put("mouthShrugUpper", [0, 0.0015 * s, 0.0008 * s], lipsW * (y > lipY ? 1 : 0));
      put("mouthShrugLower", [0, 0.002 * s, 0.001 * s], lipsW * (y < lipY ? 1 : 0.3));
      put("mouthClose", [0, (lipY - y) * 0.2, 0], lipsW);
    }
    // Cheek puff.
    for (const o of [-1, 1]) {
      const c = [mx + o * (mouthHalfW + 0.016 * s), lipY + 0.008 * s];
      const w = smooth(Math.hypot(x - c[0], y - c[1]) / (0.026 * s));
      put("cheekPuff", [o * 0.003 * s, 0, 0.004 * s], w);
    }
    return out;
  };
  return { field, seam, seamX0, seamX1, mx, mouthHalfW, s, rotX };
}

/** Jaw rotation at jawOpen = 1 (radians). */
const JAW_ANGLE = 0.2;
const INNER_UPPER = [78, 191, 80, 81, 82, 13, 312, 311, 310, 415, 308];
const INNER_LOWER = [78, 95, 88, 178, 87, 14, 317, 402, 318, 324, 308];

/**
 * Opens the lip seam: removes the thin row of triangles that bridges upper and lower lip between the
 * inner mouth corners, so jawOpen can part the lips (the dark mouth interior shows through the slit).
 */
function cutLipSeam(prims, shape, frontZ, doc, buffer) {
  const { seam, seamX0, seamX1, s } = shape;
  let removed = 0;
  for (const p of prims) {
    const P = p.getAttribute("POSITION").getArray(), idx = p.getIndices().getArray(), keep = [];
    for (let t = 0; t < idx.length; t += 3) {
      let above = 0, below = 0, inside = true;
      for (let k = 0; k < 3 && inside; k++) {
        const v = idx[t + k], x = P[v * 3], y = P[v * 3 + 1], z = P[v * 3 + 2];
        if (x <= seamX0 + 0.0006 || x >= seamX1 - 0.0006) { inside = false; break; }
        const d = y - seam(x);
        if (Math.abs(d) > 0.012 * s) { inside = false; break; }
        const fz = frontZ(x, y);
        if (fz === undefined || z < fz - 0.006) { inside = false; break; }
        if (d >= 0) above++; else below++;
      }
      if (inside && above && below) { removed++; continue; }
      keep.push(idx[t], idx[t + 1], idx[t + 2]);
    }
    if (keep.length !== idx.length) p.setIndices(doc.createAccessor().setType("SCALAR").setArray(new idx.constructor(keep)).setBuffer(buffer));
  }
  return removed;
}

/** Dark mouth interior and teeth behind the lip seam (lower teeth follow jawOpen). */
function mouthInterior(doc, buffer, shape, frontZ, names) {
  const { seam, mx, mouthHalfW, s, rotX } = shape;
  const sy = seam(mx), sz = frontZ(mx, sy) ?? 0;
  const prims = [];
  const make = (positions, indices, colour, rough, moving, extraDy = null) => {
    const n = positions.length / 3, normals = new Float32Array(n * 3);
    for (let t = 0; t < indices.length; t += 3) {
      const [a, b, c] = [indices[t], indices[t + 1], indices[t + 2]].map((i) => [positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]]);
      const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
      const nx = u[1] * v[2] - u[2] * v[1], ny = u[2] * v[0] - u[0] * v[2], nz = u[0] * v[1] - u[1] * v[0];
      for (const i of [indices[t], indices[t + 1], indices[t + 2]]) { normals[i * 3] += nx; normals[i * 3 + 1] += ny; normals[i * 3 + 2] += nz; }
    }
    for (let i = 0; i < n; i++) { const l = Math.hypot(normals[i * 3], normals[i * 3 + 1], normals[i * 3 + 2]) || 1; for (let c = 0; c < 3; c++) normals[i * 3 + c] /= l; }
    const mat = doc.createMaterial(colour.name).setBaseColorFactor(colour.rgba).setRoughnessFactor(rough).setMetallicFactor(0);
    const prim = doc.createPrimitive().setMaterial(mat)
      .setAttribute("POSITION", doc.createAccessor().setType("VEC3").setArray(new Float32Array(positions)).setBuffer(buffer))
      .setAttribute("NORMAL", doc.createAccessor().setType("VEC3").setArray(normals).setBuffer(buffer))
      .setIndices(doc.createAccessor().setType("SCALAR").setArray(new Uint16Array(indices)).setBuffer(buffer));
    for (const name of names) {
      const d = new Float32Array(n * 3);
      if (name === "jawOpen" && moving) for (let i = 0; i < n; i++) {
        const r = rotX([positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]], JAW_ANGLE * moving(positions[i * 3 + 1], positions[i * 3]));
        d[i * 3 + 1] = r[1] - positions[i * 3 + 1]; d[i * 3 + 2] = r[2] - positions[i * 3 + 2];
      }
      if (name === "jawOpen" && extraDy) for (let i = 0; i < n; i++) d[i * 3 + 1] += extraDy(positions[i * 3]);
      prim.addTarget(doc.createPrimitiveTarget(name).setAttribute("POSITION", doc.createAccessor().setType("VEC3").setArray(d).setBuffer(buffer)));
    }
    prims.push(prim);
  };
  // Interior: a dark shell following the face 8 mm behind its surface (visible only through the opened seam).
  const { seamX0, seamX1 } = shape;
  const behind = (x, y, depth) => (frontZ(x, y) ?? sz) - depth * s;
  {
    const pos = [], idx = [], NX = 16, NY = 10, x0 = seamX0 - 0.002 * s, x1 = seamX1 + 0.002 * s, y0 = sy - 0.02 * s, y1 = sy + 0.01 * s;
    for (let j = 0; j <= NY; j++) for (let i = 0; i <= NX; i++) {
      const x = x0 + (x1 - x0) * i / NX, y = y0 + (y1 - y0) * j / NY;
      pos.push(x, y, Math.min(behind(x, y, 0.009), behind(x, sy, 0.009)));
    }
    for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) {
      const a = j * (NX + 1) + i, b = a + NX + 1;
      idx.push(a, a + 1, b, a + 1, b + 1, b, a, b, a + 1, a + 1, b, b + 1);
    }
    make(pos, idx, { name: "mouth-interior", rgba: [0.1, 0.02, 0.02, 1] }, 0.9, (y, x) => (y < sy ? clamp01((sy - y) / (0.006 * s)) * (0.3 + 0.7 * Math.sqrt(Math.max(0, 1 - ((x - mx) / ((seamX1 - seamX0) / 2)) ** 2))) : 0));
  }
  // Teeth: strips 4 mm behind the seam, following the face's curve, narrower than the inner corners.
  for (const [upper, name] of [[true, "teeth-upper"], [false, "teeth-lower"]]) {
    const pos = [], idx = [], SEG = 14, w = (seamX1 - seamX0) / 2 * 0.78, h = 0.0072 * s;
    for (let i = 0; i <= SEG; i++) {
      const x = mx + (i / SEG * 2 - 1) * w, sy2 = seam(x), z = behind(x, sy2, 0.0045);
      // Hidden behind the closed lips at rest; jawOpen slides them into view (see extraDy below).
      const y0 = upper ? sy2 + 0.0008 * s : sy2 - 0.0008 * s, y1 = upper ? sy2 + h : sy2 - h;
      pos.push(x, y0, z, x, y1, Math.min(z, behind(x, y1, 0.0045)));
    }
    for (let i = 0; i < SEG; i++) { const a = i * 2; idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3, a, a + 1, a + 2, a + 1, a + 3, a + 2); }
    // Lower teeth follow the opening at the centre of the mouth.
    const taper = (x) => 0.3 + 0.7 * Math.sqrt(Math.max(0, 1 - ((x - mx) / ((seamX1 - seamX0) / 2)) ** 2));
    make(pos, idx, { name, rgba: [0.86, 0.84, 0.8, 1] }, 0.35, upper ? null : (y, x) => taper(x), (x) => (upper ? -0.0034 : 0.0024) * s * taper(x));
  }
  return prims;
}

/** Copy the triangles selected by `keep` (per triangle) out of a primitive into new, compacted attribute arrays. */
function subset(prim, keep) {
  const idx = prim.getIndices().getArray(), sem = prim.listSemantics();
  const remap = new Map(), newIdx = [];
  for (let t = 0; t < idx.length / 3; t++) {
    if (!keep(t)) continue;
    for (let k = 0; k < 3; k++) {
      const v = idx[t * 3 + k];
      let n = remap.get(v);
      if (n === undefined) remap.set(v, (n = remap.size));
      newIdx.push(n);
    }
  }
  const order = [...remap.keys()];
  const attrs = {};
  for (const s of sem) {
    const acc = prim.getAttribute(s), size = acc.getElementSize(), src = acc.getArray();
    const dst = new src.constructor(order.length * size);
    order.forEach((v, i) => { for (let c = 0; c < size; c++) dst[i * size + c] = src[v * size + c]; });
    attrs[s] = { type: acc.getType(), array: dst, normalized: acc.getNormalized() };
  }
  return { attrs, indices: newIdx, count: order.length };
}

export function buildFaceMorphs({ doc, mesh, prims, F, head, frontZ, buffer, scene }) {
  const shape = faceShapeField(F, frontZ, head);
  const field = shape.field;
  const seamTriangles = cutLipSeam(prims, shape, frontZ, doc, buffer);
  // Evaluate the field once per primitive vertex.
  const perPrim = prims.map((p) => {
    const P = p.getAttribute("POSITION").getArray(), n = P.length / 3, d = new Array(n);
    for (let i = 0; i < n; i++) d[i] = field(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]);
    return d;
  });
  const names = [...new Set(perPrim.flatMap((d) => d.flatMap((o) => (o ? Object.keys(o) : []))))].sort();
  if (!names.length) return { names: [], vertices: 0 };

  const faceMesh = doc.createMesh("avatar-face");
  let faceVerts = 0;
  prims.forEach((p, pi) => {
    const d = perPrim[pi], idx = p.getIndices().getArray();
    const moves = (t) => d[idx[t * 3]] || d[idx[t * 3 + 1]] || d[idx[t * 3 + 2]];
    if (!idx.some((_, k) => k % 3 === 0 && moves(k / 3))) return;
    const face = subset(p, (t) => !!moves(t));
    const rest = subset(p, (t) => !moves(t));
    // Morph deltas for the face primitive (vertex order of `subset`).
    const order = [];
    { const seen = new Set(); for (let t = 0; t < idx.length / 3; t++) if (moves(t)) for (let k = 0; k < 3; k++) { const v = idx[t * 3 + k]; if (!seen.has(v)) { seen.add(v); order.push(v); } } }
    const fp = doc.createPrimitive().setMaterial(p.getMaterial());
    for (const [s, a] of Object.entries(face.attrs)) fp.setAttribute(s, doc.createAccessor().setType(a.type).setArray(a.array).setNormalized(a.normalized).setBuffer(buffer));
    fp.setIndices(doc.createAccessor().setType("SCALAR").setArray(face.count > 65535 ? Uint32Array.from(face.indices) : Uint16Array.from(face.indices)).setBuffer(buffer));
    for (const name of names) {
      const arr = new Float32Array(order.length * 3);
      order.forEach((v, i) => { const o = d[v]?.[name]; if (o) arr.set(o, i * 3); });
      fp.addTarget(doc.createPrimitiveTarget(name).setAttribute("POSITION", doc.createAccessor().setType("VEC3").setArray(arr).setBuffer(buffer)));
    }
    faceMesh.addPrimitive(fp);
    faceVerts += face.count;
    // Replace the original primitive's data with the remaining triangles.
    if (!rest.count) { p.dispose(); return; }
    for (const [s, a] of Object.entries(rest.attrs)) p.setAttribute(s, doc.createAccessor().setType(a.type).setArray(a.array).setNormalized(a.normalized).setBuffer(buffer));
    p.setIndices(doc.createAccessor().setType("SCALAR").setArray(rest.count > 65535 ? Uint32Array.from(rest.indices) : Uint16Array.from(rest.indices)).setBuffer(buffer));
  });
  for (const p of mouthInterior(doc, buffer, shape, frontZ, names)) faceMesh.addPrimitive(p);
  faceMesh.setWeights(names.map(() => 0)).setExtras({ targetNames: names });
  const node = doc.createNode("avatar-face").setMesh(faceMesh);
  scene.addChild(node);
  return { names, vertices: faceVerts, node, mesh: faceMesh, seamTriangles };
}
