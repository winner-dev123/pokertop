import { seededRng } from "../rng";

export interface IdleOutput {
  /** 0 = open, 1 = closed. */
  blink: number;
  headPitch: number;
  headYaw: number;
  headRoll: number;
  /** Breathing cycle 0..1 (0 = exhaled). */
  breath: number;
  eyeYaw: number;
  eyePitch: number;
  /** Very subtle resting smile 0..1. */
  smile: number;
}

export interface IdleOptions {
  /** Yaw angles (radians, avatar-local) of things worth glancing at, e.g. other players. */
  glanceYaws?: number[];
  /** Pitch used when glancing down at the table/cards. */
  tablePitch?: number;
}

const BLINK_CLOSE = 0.07;
const BLINK_OPEN = 0.11;

/**
 * Procedural idle layer: breathing, natural randomized blinking, micro head motion
 * and occasional glances. Fully deterministic per seed so avatars are
 * desynchronized from each other but stable across re-renders.
 */
export class ProceduralIdle {
  readonly out: IdleOutput = { blink: 0, headPitch: 0, headYaw: 0, headRoll: 0, breath: 0, eyeYaw: 0, eyePitch: 0, smile: 0 };
  private readonly rand: () => number;
  private t = 0;
  private nextBlink: number;
  private blinkStart = -1;
  private pendingDoubleBlink = false;
  private nextGlance: number;
  private glanceEnd = 0;
  private glanceYaw = 0;
  private glancePitch = 0;
  private headYaw = 0;
  private headPitch = 0;
  private eyeYaw = 0;
  private eyePitch = 0;
  private readonly breathHz: number;
  private readonly phases: number[];
  private readonly freqs: number[];
  private readonly smileBase: number;

  constructor(seed: string, public options: IdleOptions = {}) {
    this.rand = seededRng(seed);
    this.breathHz = 0.2 + this.rand() * 0.08;
    this.phases = Array.from({ length: 6 }, () => this.rand() * Math.PI * 2);
    this.freqs = Array.from({ length: 6 }, () => 0.07 + this.rand() * 0.16);
    this.nextBlink = 0.5 + this.rand() * 3;
    this.nextGlance = 2 + this.rand() * 6;
    this.smileBase = 0.04 + this.rand() * 0.06;
  }

  update(dtSeconds: number): IdleOutput {
    const dt = Math.min(Math.max(dtSeconds, 0), 0.1);
    this.t += dt;
    const t = this.t;
    const o = this.out;

    // --- blinking ---------------------------------------------------------
    if (this.blinkStart < 0 && t >= this.nextBlink) this.blinkStart = t;
    if (this.blinkStart >= 0) {
      const e = t - this.blinkStart;
      if (e < BLINK_CLOSE) o.blink = e / BLINK_CLOSE;
      else if (e < BLINK_CLOSE + BLINK_OPEN) o.blink = 1 - (e - BLINK_CLOSE) / BLINK_OPEN;
      else {
        o.blink = 0;
        this.blinkStart = -1;
        if (!this.pendingDoubleBlink && this.rand() < 0.15) {
          this.pendingDoubleBlink = true;
          this.nextBlink = t + 0.12;
        } else {
          this.pendingDoubleBlink = false;
          // Humans blink ~15–20 times/min with irregular spacing.
          this.nextBlink = t + 1.8 + this.rand() * 4.2;
        }
      }
    }

    // --- glances ------------------------------------------------------------
    if (t >= this.nextGlance) {
      const r = this.rand();
      const yaws = this.options.glanceYaws ?? [];
      if (r < 0.45) {
        this.glanceYaw = (this.rand() - 0.5) * 0.2;
        this.glancePitch = this.options.tablePitch ?? 0.22;
      } else if (r < 0.85) {
        this.glanceYaw = yaws.length ? yaws[Math.floor(this.rand() * yaws.length)]! : (this.rand() - 0.5) * 1.0;
        this.glancePitch = (this.rand() - 0.5) * 0.08;
      } else {
        this.glanceYaw = 0;
        this.glancePitch = 0;
      }
      this.glanceEnd = t + 1.2 + this.rand() * 2.2;
      this.nextGlance = this.glanceEnd + 2.5 + this.rand() * 6;
    }
    const glancing = t < this.glanceEnd;
    const gy = glancing ? this.glanceYaw : 0;
    const gp = glancing ? this.glancePitch : 0;
    // Eyes lead, head follows (and only part of the way).
    const kEye = 1 - Math.exp(-dt * 12);
    const kHead = 1 - Math.exp(-dt * 2.5);
    this.eyeYaw += (gy * 0.5 - this.eyeYaw) * kEye;
    this.eyePitch += (gp * 0.4 - this.eyePitch) * kEye;
    this.headYaw += (gy * 0.6 - this.headYaw) * kHead;
    this.headPitch += (gp * 0.7 - this.headPitch) * kHead;

    // --- micro motion -------------------------------------------------------
    const s = (i: number) => Math.sin(t * Math.PI * 2 * this.freqs[i]! + this.phases[i]!);
    o.headYaw = this.headYaw + 0.03 * s(0) + 0.012 * s(1);
    o.headPitch = this.headPitch + 0.018 * s(2) + 0.008 * s(3);
    o.headRoll = 0.014 * s(4);
    o.eyeYaw = this.eyeYaw;
    o.eyePitch = this.eyePitch;
    o.breath = 0.5 - 0.5 * Math.cos(t * Math.PI * 2 * this.breathHz + this.phases[5]!);
    o.smile = this.smileBase * (0.6 + 0.4 * s(5));
    return o;
  }
}
