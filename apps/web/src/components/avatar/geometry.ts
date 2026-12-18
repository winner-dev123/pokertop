import * as THREE from "three";

/** Head silhouette (radius, height) from chin to crown, relative to the head center. */
export const HEAD_PROFILE: ReadonlyArray<readonly [number, number]> = [
  [0.0, -0.118], [0.022, -0.116], [0.04, -0.108], [0.054, -0.094], [0.064, -0.075], [0.071, -0.052],
  [0.077, -0.025], [0.082, 0.0], [0.086, 0.03], [0.087, 0.055], [0.083, 0.08], [0.073, 0.1],
  [0.056, 0.115], [0.032, 0.124], [0.0, 0.127],
];
export const HEAD_DEPTH = 1.12;

/** Torso silhouette (radius, height above the hips). Scaled to an oval in z. */
export const TORSO_PROFILE: ReadonlyArray<readonly [number, number]> = [
  [0.0, -0.02], [0.15, -0.01], [0.168, 0.06], [0.158, 0.16], [0.162, 0.24], [0.18, 0.33],
  [0.19, 0.41], [0.182, 0.46], [0.15, 0.505], [0.09, 0.53], [0.055, 0.545], [0.0, 0.548],
];
export const TORSO_DEPTH = 0.6;

/** Catmull-Rom resampled head profile — smooth silhouette and a fine hairline. */
const HEAD_POINTS: THREE.Vector2[] = new THREE.SplineCurve(HEAD_PROFILE.map(([r, y]) => new THREE.Vector2(r, y))).getPoints(56);
for (const p of HEAD_POINTS) p.x = Math.max(0, p.x);
const HEAD_SAMPLED: ReadonlyArray<readonly [number, number]> = HEAD_POINTS.map((p) => [Math.max(0, p.x), p.y] as const);

function profileRadius(profile: ReadonlyArray<readonly [number, number]>, y: number): number {
  for (let i = 0; i < profile.length - 1; i++) {
    const [r0, y0] = profile[i]!;
    const [r1, y1] = profile[i + 1]!;
    if (y >= y0 && y <= y1) return r0 + ((r1 - r0) * (y - y0)) / (y1 - y0 || 1);
  }
  return 0;
}

/** Z of the face surface at (x, y) in head space â€” used to seat features on the skin. */
export function headSurfaceZ(x: number, y: number): number {
  const r = profileRadius(HEAD_SAMPLED, y);
  return HEAD_DEPTH * Math.sqrt(Math.max(0, r * r - x * x));
}

export function headRadiusAt(y: number): number {
  return profileRadius(HEAD_SAMPLED, y);
}

/**
 * Scalp/hair shell: the head surface pushed out by `thickness` (fraction), keeping
 * only triangles above a tilted hairline plane (high at the forehead, low at the nape).
 * Caller owns (and must dispose) the returned geometry.
 */
export function createScalpGeometry(thickness: number, hairlineFront: number, hairlineBack: number): THREE.BufferGeometry {
  const pts = HEAD_SAMPLED.map(([r, y]) => new THREE.Vector2(r * (1 + thickness), y * (1 + thickness)));
  const lathe = new THREE.LatheGeometry(pts, 48);
  const pos = lathe.getAttribute("position");
  const index = lathe.getIndex()!;
  const zRef = 0.09;
  const mid = (hairlineFront + hairlineBack) / 2;
  const slope = (hairlineFront - hairlineBack) / 2 / zRef;
  const above = (i: number) => pos.getY(i) > mid + slope * (pos.getZ(i) * HEAD_DEPTH);
  const kept: number[] = [];
  for (let i = 0; i < index.count; i += 3) {
    const a = index.getX(i), b = index.getX(i + 1), c = index.getX(i + 2);
    if (above(a) && above(b) && above(c)) kept.push(a, b, c);
  }
  lathe.setIndex(kept);
  return lathe;
}

export interface AvatarGeometries {
  head: THREE.LatheGeometry;
  torso: THREE.LatheGeometry;
  sphere: THREE.SphereGeometry;
  sphereLow: THREE.SphereGeometry;
  hemiTop: THREE.SphereGeometry;
  hemiBottom: THREE.SphereGeometry;
  capsule: THREE.CapsuleGeometry;
  cylinder: THREE.CylinderGeometry;
  box: THREE.BoxGeometry;
  disc: THREE.CircleGeometry;
  torus: THREE.TorusGeometry;
  hairCapBuzz: THREE.SphereGeometry;
  hairCap: THREE.SphereGeometry;
  hairCapLong: THREE.SphereGeometry;
  hairBack: THREE.CylinderGeometry;
  beardShell: THREE.SphereGeometry;
  triangle: THREE.BufferGeometry;
}

function lathe(profile: ReadonlyArray<readonly [number, number]>, segments: number): THREE.LatheGeometry {
  return new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), segments);
}

function createGeometries(): AvatarGeometries {
  const tri = new THREE.BufferGeometry();
  tri.setAttribute("position", new THREE.Float32BufferAttribute([-0.5, 0.5, 0, 0.5, 0.5, 0, 0, -0.5, 0], 3));
  tri.setAttribute("normal", new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 0, 0, 1], 3));
  return {
    head: new THREE.LatheGeometry(HEAD_POINTS, 48),
    torso: lathe(TORSO_PROFILE, 32),
    sphere: new THREE.SphereGeometry(1, 24, 16),
    sphereLow: new THREE.SphereGeometry(1, 10, 8),
    hemiTop: new THREE.SphereGeometry(1, 20, 8, 0, Math.PI * 2, 0, Math.PI / 2),
    hemiBottom: new THREE.SphereGeometry(1, 20, 8, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2),
    capsule: new THREE.CapsuleGeometry(1, 1, 6, 14),
    cylinder: new THREE.CylinderGeometry(1, 1, 1, 24, 1),
    box: new THREE.BoxGeometry(1, 1, 1),
    disc: new THREE.CircleGeometry(1, 28),
    torus: new THREE.TorusGeometry(1, 0.12, 8, 36),
    hairCapBuzz: new THREE.SphereGeometry(1, 32, 16, 0, Math.PI * 2, 0, 1.3),
    hairCap: new THREE.SphereGeometry(1, 32, 16, 0, Math.PI * 2, 0, 1.45),
    hairCapLong: new THREE.SphereGeometry(1, 32, 16, 0, Math.PI * 2, 0, 1.75),
    // Back half of an open cylinder for long hair falling behind the shoulders.
    hairBack: new THREE.CylinderGeometry(1, 1.15, 1, 24, 1, true, Math.PI / 2, Math.PI),
    // Lower-front shell for beards (in the jaw group).
    beardShell: new THREE.SphereGeometry(1, 28, 12, -Math.PI * 0.05, Math.PI * 1.1, Math.PI * 0.6, Math.PI * 0.36),
    triangle: tri,
  };
}

let shared: AvatarGeometries | null = null;
let refs = 0;

/** Geometries are shared by every avatar and disposed when the last one unmounts. */
export function acquireAvatarGeometries(): AvatarGeometries {
  if (!shared) shared = createGeometries();
  refs++;
  return shared;
}

export function releaseAvatarGeometries(): void {
  refs = Math.max(0, refs - 1);
  if (refs === 0 && shared) {
    for (const g of Object.values(shared)) (g as THREE.BufferGeometry).dispose();
    shared = null;
  }
}
