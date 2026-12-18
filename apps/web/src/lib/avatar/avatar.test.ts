import { AnimationState, BLENDSHAPE_INDEX as I, TrackingStatus, createBlendshapeVector, type AnimationFrame } from "@pokertop/shared";
import { describe, expect, it } from "vitest";
import { AvatarAnimator } from "./animator";
import { AvatarDriver, LIVE_TIMEOUT_MS } from "./driver";
import { ProceduralIdle } from "./idle";
import { InterpolationBuffer } from "./interpolation";
import { arkitIndexForMorph, buildMorphMap } from "./morphNames";

function frame(seq: number, timestamp: number, jaw: number, tracking = TrackingStatus.Tracking): AnimationFrame {
  const blendshapes = createBlendshapeVector();
  blendshapes[I.jawOpen] = jaw;
  return { version: 1, playerSlot: 2, seq, timestamp, tracking, state: AnimationState.Idle, headRotation: [0, 0, 0, 1], eye: null, blendshapes };
}

describe("InterpolationBuffer", () => {
  it("interpolates between samples rendered delayMs behind, and holds the newest", () => {
    const b = new InterpolationBuffer(100);
    const offset = 5000; // receiver clock is 5 s ahead of the sender
    const bs = createBlendshapeVector();
    for (let i = 0; i <= 4; i++) {
      bs[I.jawOpen] = i / 4;
      b.push(i * 40, i * 40 + offset, bs, [0, 0, 0, 1], null);
    }
    const out = createBlendshapeVector();
    const q: [number, number, number, number] = [0, 0, 0, 1];
    // local 5160 → sender time 60 → halfway between samples at 40 (0.25) and 80 (0.5)
    expect(b.sample(5160, out, q)).toBe(true);
    expect(out[I.jawOpen]).toBeCloseTo(0.375, 3);
    b.sample(99999, out, q);
    expect(out[I.jawOpen]).toBeCloseTo(1);
  });

  it("drops out-of-order samples and absorbs network jitter via the minimum offset", () => {
    const b = new InterpolationBuffer(100);
    const bs = createBlendshapeVector();
    expect(b.push(100, 1100, bs, [0, 0, 0, 1], null)).toBe(true);
    expect(b.push(60, 1180, bs, [0, 0, 0, 1], null)).toBe(false);
    b.push(140, 1190, bs, [0, 0, 0, 1], null); // late packet: offset 1050 shouldn't raise the estimate much
    expect(b.clockOffset!).toBeLessThan(1002);
  });
});

describe("AvatarDriver", () => {
  it("drops stale/duplicate sequence numbers, but accepts a restart after a timeout", () => {
    const d = new AvatarDriver();
    expect(d.pushRemote(frame(10, 0, 0.1), 1000)).toBe(true);
    expect(d.pushRemote(frame(9, 40, 0.2), 1040)).toBe(false);
    expect(d.pushRemote(frame(10, 40, 0.2), 1040)).toBe(false);
    expect(d.pushRemote(frame(11, 40, 0.2), 1040)).toBe(true);
    // Sender reconnects and restarts at seq 1 after a long gap.
    expect(d.pushRemote(frame(1, 5000, 0.3), 1040 + LIVE_TIMEOUT_MS + 1)).toBe(true);
  });

  it("is live only while tracked frames keep arriving", () => {
    const d = new AvatarDriver();
    d.pushRemote(frame(1, 0, 0.5), 1000);
    expect(d.isLive(1000)).toBe(true);
    expect(d.isLive(1000 + LIVE_TIMEOUT_MS + 1)).toBe(false);
    d.pushRemote(frame(2, 40, 0.5, TrackingStatus.Standardized), 1040);
    expect(d.isLive(1040)).toBe(false);
  });
});

describe("AvatarAnimator", () => {
  it("crossfades from idle to tracking and back when frames stop", () => {
    const d = new AvatarDriver();
    const a = new AvatarAnimator(d, "player-1");
    const target = createBlendshapeVector();
    target[I.jawOpen] = 1;
    let now = 0;
    for (let i = 0; i < 60; i++) {
      now += 16;
      d.setLocal(target, [0, 0, 0, 1], TrackingStatus.Tracking, now);
      a.update(0.016, now);
    }
    expect(a.liveWeight).toBeGreaterThan(0.95);
    expect(a.bs[I.jawOpen]).toBeGreaterThan(0.9);
    // No more frames: after the timeout the avatar returns to idle.
    for (let i = 0; i < 300; i++) a.update(0.016, (now += 16));
    expect(a.liveWeight).toBe(0);
    expect(a.bs[I.jawOpen]).toBeCloseTo(0, 3);
  });
});

describe("ProceduralIdle", () => {
  it("blinks at a natural rate and differs between seeds", () => {
    const a = new ProceduralIdle("alice");
    const b = new ProceduralIdle("bob");
    let blinksA = 0;
    let closed = false;
    let diff = 0;
    for (let i = 0; i < 60 * 60; i++) {
      const oa = a.update(1 / 60);
      const ob = b.update(1 / 60);
      if (oa.blink > 0.9 && !closed) { blinksA++; closed = true; }
      if (oa.blink < 0.1) closed = false;
      diff += Math.abs(oa.headYaw - ob.headYaw);
    }
    expect(blinksA).toBeGreaterThan(8); // per minute
    expect(blinksA).toBeLessThan(40);
    expect(diff).toBeGreaterThan(0.5);
  });
});

describe("GLB morph name mapping", () => {
  it("handles prefixes, casing and side suffixes", () => {
    expect(arkitIndexForMorph("jawOpen")).toBe(I.jawOpen);
    expect(arkitIndexForMorph("blendShape1.jawOpen")).toBe(I.jawOpen);
    expect(arkitIndexForMorph("BS_mouthSmileLeft")).toBe(I.mouthSmileLeft);
    expect(arkitIndexForMorph("EYEBLINKRIGHT")).toBe(I.eyeBlinkRight);
    expect(arkitIndexForMorph("eyeBlink_L")).toBe(I.eyeBlinkLeft);
    expect(arkitIndexForMorph("Face|browDown.R")).toBe(I.browDownRight);
    expect(arkitIndexForMorph("Smile_Big")).toBeUndefined();
    expect(buildMorphMap({ "blendShape1.jawOpen": 3, other: 4 })).toEqual([[3, I.jawOpen]]);
  });
});
