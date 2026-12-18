/**
 * One Euro Filter (Casiez, Roussel, Vogel — CHI 2012).
 * Adaptive low-pass: heavy smoothing when the signal is slow (kills jitter on a
 * resting face), light smoothing when it moves fast (keeps blinks/speech crisp).
 */
export interface OneEuroParams {
  /** Minimum cutoff frequency (Hz). Lower = smoother at rest. */
  minCutoff: number;
  /** Speed coefficient. Higher = less lag during fast motion. */
  beta: number;
  /** Cutoff for the derivative estimate (Hz). */
  dCutoff: number;
}

export const DEFAULT_ONE_EURO: OneEuroParams = { minCutoff: 1.2, beta: 0.4, dCutoff: 1.0 };

function alpha(cutoff: number, dtSeconds: number): number {
  const tau = 1 / (2 * Math.PI * cutoff);
  return 1 / (1 + tau / dtSeconds);
}

export class OneEuroFilter {
  private x: number | null = null;
  private dx = 0;
  private lastT: number | null = null;

  constructor(public params: OneEuroParams = DEFAULT_ONE_EURO) {}

  /** @param value raw sample  @param tMs timestamp in milliseconds */
  filter(value: number, tMs: number): number {
    if (this.x === null || this.lastT === null) {
      this.x = value;
      this.lastT = tMs;
      return value;
    }
    const dt = Math.max((tMs - this.lastT) / 1000, 1e-3);
    this.lastT = tMs;
    const rawDx = (value - this.x) / dt;
    this.dx += alpha(this.params.dCutoff, dt) * (rawDx - this.dx);
    const cutoff = this.params.minCutoff + this.params.beta * Math.abs(this.dx);
    this.x += alpha(cutoff, dt) * (value - this.x);
    return this.x;
  }

  reset(): void {
    this.x = null;
    this.lastT = null;
    this.dx = 0;
  }
}

/** A bank of independent filters for a fixed-length vector (e.g. 52 blendshapes). */
export class OneEuroFilterBank {
  private readonly filters: OneEuroFilter[];
  constructor(size: number, params: OneEuroParams = DEFAULT_ONE_EURO) {
    this.filters = Array.from({ length: size }, () => new OneEuroFilter(params));
  }
  apply(values: Float32Array, tMs: number, out: Float32Array = values): Float32Array {
    for (let i = 0; i < this.filters.length; i++) out[i] = this.filters[i]!.filter(values[i] ?? 0, tMs);
    return out;
  }
  setParams(params: OneEuroParams): void {
    for (const f of this.filters) f.params = params;
  }
  reset(): void {
    for (const f of this.filters) f.reset();
  }
}
