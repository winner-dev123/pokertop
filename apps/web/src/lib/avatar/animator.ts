import { BLENDSHAPE_INDEX, createBlendshapeVector } from "@pokertop/shared";
import { type Quat, clampQuatAngle, identityQuat, quatFromEulerYXZ, slerpQuat } from "../math/quat";
import type { AvatarDriver } from "./driver";
import { ProceduralIdle } from "./idle";

const MAX_HEAD_ANGLE = (55 * Math.PI) / 180;
const I = BLENDSHAPE_INDEX;

/**
 * Per-avatar animation state, evaluated once per rendered frame:
 *   final = idle × (1 − w) + smoothed(tracked) × w
 * where w crossfades toward 1 while the driver is live and toward 0 otherwise.
 * Pure (no three.js / DOM) so it can be unit tested.
 */
export class AvatarAnimator {
  /** Final blendshape coefficients to apply to the rig. */
  readonly bs = createBlendshapeVector();
  readonly headQuat: Quat = identityQuat();
  eyeYaw = 0;
  eyePitch = 0;
  breath = 0;
  /** 0 = fully procedural idle, 1 = fully tracked. */
  liveWeight = 0;

  private readonly tracked = createBlendshapeVector();
  private readonly smoothed = createBlendshapeVector();
  private readonly trackedQuat: Quat = identityQuat();
  private readonly smoothedQuat: Quat = identityQuat();
  private readonly idleQuat: Quat = identityQuat();
  readonly idle: ProceduralIdle;

  constructor(
    public driver: AvatarDriver,
    seed: string,
    /** Blendshape smoothing rate (1/s). Higher = snappier. */
    public smoothingRate = 22,
  ) {
    this.idle = new ProceduralIdle(seed);
  }

  update(dtSeconds: number, now: number): void {
    const dt = Math.min(Math.max(dtSeconds, 0), 0.1);
    const idle = this.idle.update(dt);
    const hasTracked = this.driver.sampleTracked(now, this.tracked, this.trackedQuat);

    const fade = 1 - Math.exp(-dt * 5); // ≈200 ms crossfade
    this.liveWeight += ((hasTracked ? 1 : 0) - this.liveWeight) * fade;
    if (this.liveWeight < 1e-3) this.liveWeight = 0;

    if (hasTracked) {
      const k = 1 - Math.exp(-dt * this.smoothingRate);
      for (let i = 0; i < this.smoothed.length; i++) this.smoothed[i]! += (this.tracked[i]! - this.smoothed[i]!) * k;
      slerpQuat(this.smoothedQuat, this.trackedQuat, 1 - Math.exp(-dt * 16), this.smoothedQuat);
    }

    const w = this.liveWeight;
    const iw = 1 - w;
    for (let i = 0; i < this.bs.length; i++) this.bs[i] = this.smoothed[i]! * w;
    this.bs[I.eyeBlinkLeft]! += idle.blink * iw;
    this.bs[I.eyeBlinkRight]! += idle.blink * iw;
    this.bs[I.mouthSmileLeft]! += idle.smile * iw;
    this.bs[I.mouthSmileRight]! += idle.smile * iw;

    quatFromEulerYXZ(idle.headPitch, idle.headYaw, idle.headRoll, this.idleQuat);
    slerpQuat(this.idleQuat, this.smoothedQuat, w, this.headQuat);
    clampQuatAngle(this.headQuat, MAX_HEAD_ANGLE);

    this.eyeYaw = idle.eyeYaw * iw;
    this.eyePitch = idle.eyePitch * iw;
    this.breath = idle.breath;
  }
}
