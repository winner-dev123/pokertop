import { type AnimationFrame, TrackingStatus, createBlendshapeVector, isSeqNewer } from "@pokertop/shared";
import { type Quat, copyQuat, identityQuat } from "../math/quat";
import { InterpolationBuffer } from "./interpolation";

/** If no frame arrives for this long, the avatar crossfades back to procedural idle. */
export const LIVE_TIMEOUT_MS = 1500;
export const NETWORK_DELAY_MS = 100;

/**
 * Mutable, React-free handle that tracking and network code write into and the
 * renderer reads every frame. Never mirror this into React state.
 */
export class AvatarDriver {
  readonly target = createBlendshapeVector();
  readonly targetQuat: Quat = identityQuat();
  status: TrackingStatus = TrackingStatus.Off;
  lastUpdate = Number.NEGATIVE_INFINITY;
  /** Where the current data comes from. */
  source: "none" | "local" | "remote" | "manual" = "none";
  readonly buffer = new InterpolationBuffer(NETWORK_DELAY_MS);
  private lastSeq: number | null = null;
  private manual: Float32Array | null = null;

  /** Local camera pipeline output (already filtered). */
  setLocal(bs: ArrayLike<number>, quat: Readonly<Quat>, status: TrackingStatus, now: number): void {
    this.source = "local";
    this.status = status;
    this.lastUpdate = now;
    if (status === TrackingStatus.Tracking) {
      for (let i = 0; i < this.target.length; i++) this.target[i] = bs[i] ?? 0;
      copyQuat(quat, this.targetQuat);
    }
  }

  /** Mark the local source as stopped (crossfades to idle immediately). */
  setOff(): void {
    this.status = TrackingStatus.Off;
    this.source = this.manual ? "manual" : "none";
  }

  /**
   * Remote frame from the network. Stale or out-of-order frames are dropped.
   * Returns true if the frame was accepted.
   */
  pushRemote(frame: AnimationFrame, now: number): boolean {
    const stale = now - this.lastUpdate > LIVE_TIMEOUT_MS;
    if (this.lastSeq !== null && !stale && !isSeqNewer(frame.seq, this.lastSeq)) return false;
    if (stale) this.buffer.clear(); // sender may have reconnected and restarted its sequence
    this.lastSeq = frame.seq;
    this.lastUpdate = now;
    this.status = frame.tracking;
    this.source = "remote";
    if (frame.tracking === TrackingStatus.Tracking) {
      this.buffer.push(frame.timestamp, now, frame.blendshapes, frame.headRotation, frame.eye);
    }
    return true;
  }

  /** Manual override (Character Studio expression sliders). Null clears it. */
  setManual(bs: Float32Array | null): void {
    this.manual = bs;
    if (bs) this.source = "manual";
    else if (this.source === "manual") this.source = "none";
  }

  isLive(now: number): boolean {
    if (this.manual) return true;
    return this.status === TrackingStatus.Tracking && now - this.lastUpdate <= LIVE_TIMEOUT_MS;
  }

  /** Writes the current tracked pose into the outputs; false means "use idle". */
  sampleTracked(now: number, outBs: Float32Array, outQuat: Quat): boolean {
    if (this.manual && this.status !== TrackingStatus.Tracking) {
      outBs.set(this.manual);
      copyQuat([0, 0, 0, 1], outQuat);
      return true;
    }
    if (!this.isLive(now)) return false;
    if (this.source === "remote") return this.buffer.sample(now, outBs, outQuat);
    outBs.set(this.target);
    copyQuat(this.targetQuat, outQuat);
    return true;
  }

  reset(): void {
    this.lastSeq = null;
    this.buffer.clear();
    this.status = TrackingStatus.Off;
    this.lastUpdate = Number.NEGATIVE_INFINITY;
    this.source = this.manual ? "manual" : "none";
  }
}
