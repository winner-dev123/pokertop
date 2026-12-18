import { BLENDSHAPE_COUNT } from "@pokertop/shared";
import { type Quat, copyQuat, identityQuat, slerpQuat } from "../math/quat";

interface PoseSample {
  /** Sender timestamp (ms, sender clock). */
  t: number;
  bs: Float32Array;
  quat: Quat;
  eye: [number, number];
  hasEye: boolean;
}

/**
 * Jitter buffer for remote avatar frames. Frames are rendered `delayMs` behind the
 * newest data so we can always interpolate between two real samples instead of
 * snapping when packets arrive unevenly.
 *
 * Sender and receiver clocks are unrelated, so we estimate the offset
 * (localArrival − senderTimestamp). The minimum observed offset is the
 * least-delayed packet; we snap down to new minima and drift up slowly so a
 * clock-rate difference or route change is absorbed over a few seconds.
 */
export class InterpolationBuffer {
  private readonly samples: PoseSample[] = [];
  private readonly pool: PoseSample[] = [];
  private offset: number | null = null;

  constructor(public delayMs = 100, private readonly capacity = 32) {}

  get size(): number {
    return this.samples.length;
  }

  get clockOffset(): number | null {
    return this.offset;
  }

  push(senderTs: number, localArrival: number, bs: ArrayLike<number>, quat: Readonly<Quat>, eye: readonly [number, number] | null): boolean {
    const last = this.samples[this.samples.length - 1];
    if (last && senderTs <= last.t) return false; // out of order / duplicate

    const o = localArrival - senderTs;
    if (this.offset === null || o < this.offset) this.offset = o;
    else this.offset += (o - this.offset) * 0.02;

    const s = this.samples.length >= this.capacity ? this.samples.shift()! : this.pool.pop() ?? {
      t: 0, bs: new Float32Array(BLENDSHAPE_COUNT), quat: identityQuat(), eye: [0, 0] as [number, number], hasEye: false,
    };
    s.t = senderTs;
    for (let i = 0; i < BLENDSHAPE_COUNT; i++) s.bs[i] = bs[i] ?? 0;
    copyQuat(quat, s.quat);
    s.hasEye = eye !== null;
    if (eye) { s.eye[0] = eye[0]; s.eye[1] = eye[1]; }
    this.samples.push(s);
    return true;
  }

  /**
   * Interpolated pose at local time `localNow` (minus the buffer delay).
   * Holds the newest sample rather than extrapolating. Returns false if empty.
   */
  sample(localNow: number, outBs: Float32Array, outQuat: Quat): boolean {
    const n = this.samples.length;
    if (n === 0 || this.offset === null) return false;
    const t = localNow - this.offset - this.delayMs;
    const first = this.samples[0]!;
    const last = this.samples[n - 1]!;
    if (t <= first.t || n === 1) return this.copyFrom(first, outBs, outQuat);
    if (t >= last.t) return this.copyFrom(last, outBs, outQuat);
    let i = n - 2;
    while (i > 0 && this.samples[i]!.t > t) i--;
    const a = this.samples[i]!;
    const b = this.samples[i + 1]!;
    const k = (t - a.t) / (b.t - a.t);
    for (let j = 0; j < BLENDSHAPE_COUNT; j++) outBs[j] = a.bs[j]! + (b.bs[j]! - a.bs[j]!) * k;
    slerpQuat(a.quat, b.quat, k, outQuat);
    // Drop samples that can no longer be needed (keep `a` as the lower bracket).
    while (i-- > 0) this.pool.push(this.samples.shift()!);
    return true;
  }

  clear(): void {
    while (this.samples.length) this.pool.push(this.samples.pop()!);
    this.offset = null;
  }

  private copyFrom(s: PoseSample, outBs: Float32Array, outQuat: Quat): boolean {
    outBs.set(s.bs);
    copyQuat(s.quat, outQuat);
    return true;
  }
}
