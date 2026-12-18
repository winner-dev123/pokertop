import { BLENDSHAPE_COUNT } from "@pokertop/shared";
import { type Quat, identityQuat, invertQuat, multiplyQuat, normalizeQuat } from "../math/quat";

/**
 * Neutral-face calibration. While calibrating we average the user's resting face;
 * afterwards each channel is re-mapped so the neutral value reads as 0 and the
 * remaining range is stretched back to [0, 1]:
 *   out = clamp01((raw − baseline) / (1 − baseline))
 * The resting head orientation is captured too, so "looking at your screen"
 * becomes the avatar's straight-ahead pose regardless of where the camera sits.
 */
export class NeutralCalibration {
  readonly baseline = new Float32Array(BLENDSHAPE_COUNT);
  private readonly sum = new Float64Array(BLENDSHAPE_COUNT);
  private readonly quatSum = [0, 0, 0, 0];
  private readonly neutralInverse: Quat = identityQuat();
  private count = 0;
  private until = 0;
  private active = false;
  calibrated = false;

  /** Start collecting neutral samples for `durationMs`. */
  begin(now: number, durationMs = 1000): void {
    this.sum.fill(0);
    this.quatSum.fill(0);
    this.count = 0;
    this.until = now + durationMs;
    this.active = true;
  }

  get isCalibrating(): boolean {
    return this.active;
  }

  /** Feed a raw sample; returns true when calibration just completed. */
  addSample(raw: ArrayLike<number>, headQuat: Readonly<Quat> | null, now: number): boolean {
    if (!this.active) return false;
    for (let i = 0; i < BLENDSHAPE_COUNT; i++) this.sum[i]! += raw[i] ?? 0;
    if (headQuat) {
      // Keep quaternions in one hemisphere before averaging.
      const sign = this.count > 0 && this.quatSum[3]! * headQuat[3] + this.quatSum[0]! * headQuat[0] + this.quatSum[1]! * headQuat[1] + this.quatSum[2]! * headQuat[2] < 0 ? -1 : 1;
      for (let i = 0; i < 4; i++) this.quatSum[i]! += headQuat[i]! * sign;
    }
    this.count++;
    if (now < this.until || this.count < 5) return false;
    for (let i = 0; i < BLENDSHAPE_COUNT; i++) {
      // Never treat a channel as "fully on" at rest — cap so the remap stays sane.
      this.baseline[i] = Math.min(this.sum[i]! / this.count, 0.6);
    }
    const q = normalizeQuat([this.quatSum[0]!, this.quatSum[1]!, this.quatSum[2]!, this.quatSum[3]!]);
    invertQuat(q, this.neutralInverse);
    this.active = false;
    this.calibrated = true;
    return true;
  }

  apply(raw: ArrayLike<number>, out: Float32Array): Float32Array {
    for (let i = 0; i < BLENDSHAPE_COUNT; i++) {
      const b = this.calibrated ? this.baseline[i]! : 0;
      const v = ((raw[i] ?? 0) - b) / (1 - b);
      out[i] = v < 0 ? 0 : v > 1 ? 1 : v;
    }
    return out;
  }

  /** Head rotation relative to the calibrated neutral pose. */
  applyHead(q: Readonly<Quat>, out: Quat): Quat {
    return multiplyQuat(this.neutralInverse, q, out);
  }

  reset(): void {
    this.baseline.fill(0);
    this.neutralInverse[0] = 0; this.neutralInverse[1] = 0; this.neutralInverse[2] = 0; this.neutralInverse[3] = 1;
    this.calibrated = false;
    this.active = false;
  }
}

/** Sensitivity gain then dead zone, in place. Dead zone removes resting jitter. */
export function applyGainAndDeadZone(v: Float32Array, gain: number, deadZone: number): Float32Array {
  const dz = Math.min(Math.max(deadZone, 0), 0.9);
  for (let i = 0; i < v.length; i++) {
    let x = v[i]! * gain;
    x = x > 1 ? 1 : x < 0 ? 0 : x;
    v[i] = x <= dz ? 0 : (x - dz) / (1 - dz);
  }
  return v;
}
