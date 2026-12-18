import { BLENDSHAPE_COUNT, TrackingStatus } from "@pokertop/shared";
import { type Quat, quatAngle } from "../math/quat";

export interface FrameSenderOptions {
  /** Max send rate. */
  hz: number;
  /** Always send at least this often, even if nothing changed (keepalive). */
  keepaliveMs: number;
  /** Largest per-channel blendshape change that still counts as "unchanged". */
  bsEpsilon: number;
  /** Head rotation change (radians) that still counts as "unchanged". */
  angleEpsilon: number;
}

export const DEFAULT_SENDER_OPTIONS: FrameSenderOptions = { hz: 25, keepaliveMs: 1000, bsEpsilon: 0.015, angleEpsilon: 0.008 };

/**
 * Decides whether a new animation frame is worth sending:
 *   - never faster than `hz`;
 *   - skip frames that haven't meaningfully changed;
 *   - but always send a keepalive every `keepaliveMs` so receivers don't time out.
 */
export class FrameSendPolicy {
  private lastSentAt = Number.NEGATIVE_INFINITY;
  private readonly lastBs = new Float32Array(BLENDSHAPE_COUNT);
  private readonly lastQuat: Quat = [0, 0, 0, 1];
  private lastStatus: TrackingStatus | null = null;

  constructor(readonly options: FrameSenderOptions = DEFAULT_SENDER_OPTIONS) {}

  shouldSend(now: number, bs: ArrayLike<number>, quat: Readonly<Quat>, status: TrackingStatus): boolean {
    const elapsed = now - this.lastSentAt;
    if (elapsed < 1000 / this.options.hz - 1) return false;
    if (elapsed >= this.options.keepaliveMs || status !== this.lastStatus) return true;
    if (quatAngle(quat, this.lastQuat) > this.options.angleEpsilon) return true;
    for (let i = 0; i < BLENDSHAPE_COUNT; i++) {
      if (Math.abs((bs[i] ?? 0) - this.lastBs[i]!) > this.options.bsEpsilon) return true;
    }
    return false;
  }

  markSent(now: number, bs: ArrayLike<number>, quat: Readonly<Quat>, status: TrackingStatus): void {
    this.lastSentAt = now;
    for (let i = 0; i < BLENDSHAPE_COUNT; i++) this.lastBs[i] = bs[i] ?? 0;
    this.lastQuat[0] = quat[0]; this.lastQuat[1] = quat[1]; this.lastQuat[2] = quat[2]; this.lastQuat[3] = quat[3];
    this.lastStatus = status;
  }

  reset(): void {
    this.lastSentAt = Number.NEGATIVE_INFINITY;
    this.lastStatus = null;
  }
}

/** Exponential backoff with full jitter: random in [0, min(cap, base·2^attempt)]. Floor of 250 ms. */
export function backoffDelay(attempt: number, rand: () => number = Math.random, baseMs = 500, capMs = 15000): number {
  const ceiling = Math.min(capMs, baseMs * 2 ** Math.min(attempt, 16));
  return Math.max(250, Math.round(ceiling * rand()));
}
