/**
 * Minimal quaternion helpers ([x, y, z, w]) with no three.js dependency, so the
 * mobile capture page can run the tracking pipeline without loading the 3D engine.
 */
export type Quat = [number, number, number, number];

export const identityQuat = (): Quat => [0, 0, 0, 1];

export function copyQuat(src: Readonly<Quat>, out: Quat): Quat {
  out[0] = src[0]; out[1] = src[1]; out[2] = src[2]; out[3] = src[3];
  return out;
}

export function normalizeQuat(q: Quat): Quat {
  const len = Math.hypot(q[0], q[1], q[2], q[3]);
  if (!Number.isFinite(len) || len < 1e-8) { q[0] = 0; q[1] = 0; q[2] = 0; q[3] = 1; return q; }
  q[0] /= len; q[1] /= len; q[2] /= len; q[3] /= len;
  return q;
}

/** out = a * b (apply b, then a). Safe when out aliases a or b. */
export function multiplyQuat(a: Readonly<Quat>, b: Readonly<Quat>, out: Quat): Quat {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;
  out[0] = ax * bw + aw * bx + ay * bz - az * by;
  out[1] = ay * bw + aw * by + az * bx - ax * bz;
  out[2] = az * bw + aw * bz + ax * by - ay * bx;
  out[3] = aw * bw - ax * bx - ay * by - az * bz;
  return out;
}

/** Inverse of a unit quaternion (conjugate). */
export function invertQuat(q: Readonly<Quat>, out: Quat): Quat {
  out[0] = -q[0]; out[1] = -q[1]; out[2] = -q[2]; out[3] = q[3];
  return out;
}

export function slerpQuat(a: Readonly<Quat>, b: Readonly<Quat>, t: number, out: Quat): Quat {
  let [bx, by, bz, bw] = b;
  const [ax, ay, az, aw] = a;
  let cos = ax * bx + ay * by + az * bz + aw * bw;
  if (cos < 0) { cos = -cos; bx = -bx; by = -by; bz = -bz; bw = -bw; }
  let s0: number;
  let s1: number;
  if (1 - cos > 1e-6) {
    const omega = Math.acos(Math.min(1, cos));
    const sin = Math.sin(omega);
    s0 = Math.sin((1 - t) * omega) / sin;
    s1 = Math.sin(t * omega) / sin;
  } else {
    s0 = 1 - t;
    s1 = t;
  }
  out[0] = s0 * ax + s1 * bx;
  out[1] = s0 * ay + s1 * by;
  out[2] = s0 * az + s1 * bz;
  out[3] = s0 * aw + s1 * bw;
  return normalizeQuat(out);
}

/** Angle in radians between two unit quaternions. */
export function quatAngle(a: Readonly<Quat>, b: Readonly<Quat>): number {
  const d = Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]);
  return 2 * Math.acos(Math.min(1, d));
}

/** Euler (radians) → quaternion, rotation order Y (yaw) then X (pitch) then Z (roll) — "YXZ". */
export function quatFromEulerYXZ(pitch: number, yaw: number, roll: number, out: Quat = identityQuat()): Quat {
  const c1 = Math.cos(pitch / 2), c2 = Math.cos(yaw / 2), c3 = Math.cos(roll / 2);
  const s1 = Math.sin(pitch / 2), s2 = Math.sin(yaw / 2), s3 = Math.sin(roll / 2);
  out[0] = s1 * c2 * c3 + c1 * s2 * s3;
  out[1] = c1 * s2 * c3 - s1 * c2 * s3;
  out[2] = c1 * c2 * s3 - s1 * s2 * c3;
  out[3] = c1 * c2 * c3 + s1 * s2 * s3;
  return out;
}

/**
 * Rotation part of a 4×4 column-major matrix (MediaPipe `Matrix.data`, same layout
 * as THREE.Matrix4.elements) → unit quaternion. Column scale is removed first.
 */
export function quatFromColumnMajorMatrix(m: ArrayLike<number>, out: Quat = identityQuat()): Quat {
  const sx = Math.hypot(m[0]!, m[1]!, m[2]!) || 1;
  const sy = Math.hypot(m[4]!, m[5]!, m[6]!) || 1;
  const sz = Math.hypot(m[8]!, m[9]!, m[10]!) || 1;
  const m11 = m[0]! / sx, m12 = m[4]! / sy, m13 = m[8]! / sz;
  const m21 = m[1]! / sx, m22 = m[5]! / sy, m23 = m[9]! / sz;
  const m31 = m[2]! / sx, m32 = m[6]! / sy, m33 = m[10]! / sz;
  const trace = m11 + m22 + m33;
  if (trace > 0) {
    const s = 0.5 / Math.sqrt(trace + 1.0);
    out[3] = 0.25 / s;
    out[0] = (m32 - m23) * s;
    out[1] = (m13 - m31) * s;
    out[2] = (m21 - m12) * s;
  } else if (m11 > m22 && m11 > m33) {
    const s = 2.0 * Math.sqrt(1.0 + m11 - m22 - m33);
    out[3] = (m32 - m23) / s;
    out[0] = 0.25 * s;
    out[1] = (m12 + m21) / s;
    out[2] = (m13 + m31) / s;
  } else if (m22 > m33) {
    const s = 2.0 * Math.sqrt(1.0 + m22 - m11 - m33);
    out[3] = (m13 - m31) / s;
    out[0] = (m12 + m21) / s;
    out[1] = 0.25 * s;
    out[2] = (m23 + m32) / s;
  } else {
    const s = 2.0 * Math.sqrt(1.0 + m33 - m11 - m22);
    out[3] = (m21 - m12) / s;
    out[0] = (m13 + m31) / s;
    out[1] = (m23 + m32) / s;
    out[2] = 0.25 * s;
  }
  return normalizeQuat(out);
}

/** Limit a rotation to at most `maxAngle` radians from identity (keeps necks rig-safe). */
export function clampQuatAngle(q: Quat, maxAngle: number): Quat {
  if (q[3] < 0) { q[0] = -q[0]; q[1] = -q[1]; q[2] = -q[2]; q[3] = -q[3]; }
  const angle = 2 * Math.acos(Math.min(1, q[3]));
  if (angle <= maxAngle) return q;
  return slerpQuat(identityQuat(), q, maxAngle / angle, q);
}
