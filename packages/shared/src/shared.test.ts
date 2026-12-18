import { describe, expect, it } from "vitest";
import {
  ANIMATION_FRAME_BYTES, AnimationDecodeError, AnimationState, BLENDSHAPE_COUNT, BLENDSHAPE_INDEX,
  OneEuroFilter, TrackingStatus, addMinor, blendshapesFromNamed, createBlendshapeVector,
  decodeAnimationFrame, encodeAnimationFrame, formatMinor, isSeqNewer, isValidMinorAmount,
  DEFAULT_AVATAR, getAvatarModel, peekSeq, sanitizeAvatarConfig, stampPlayerSlot,
} from "./index.js";

describe("money", () => {
  it("validates minor-unit integers", () => {
    expect(isValidMinorAmount(12300)).toBe(true);
    expect(isValidMinorAmount(0)).toBe(true);
    expect(isValidMinorAmount(-1)).toBe(false);
    expect(isValidMinorAmount(1.5)).toBe(false);
    expect(isValidMinorAmount(Number.MAX_SAFE_INTEGER + 1)).toBe(false);
    expect(isValidMinorAmount("100")).toBe(false);
  });
  it("refuses overflow", () => {
    expect(() => addMinor(Number.MAX_SAFE_INTEGER, 1)).toThrow();
  });
  it("formats without float rounding", () => {
    expect(formatMinor(12300, "USD")).toBe("$123.00");
    expect(formatMinor(1, "EUR", "en-US")).toBe("€0.01");
    expect(formatMinor(1500, "JPY", "en-US")).toBe("¥1,500");
  });
});

describe("blendshapes", () => {
  it("has the 52 ARKit names and maps MediaPipe output by name", () => {
    expect(BLENDSHAPE_COUNT).toBe(52);
    const v = blendshapesFromNamed([
      { categoryName: "_neutral", score: 1 },
      { categoryName: "jawOpen", score: 0.5 },
      { categoryName: "eyeBlinkLeft", score: 2 },
    ]);
    expect(v[BLENDSHAPE_INDEX.jawOpen]).toBeCloseTo(0.5);
    expect(v[BLENDSHAPE_INDEX.eyeBlinkLeft]).toBe(1);
    expect(v[BLENDSHAPE_INDEX.tongueOut]).toBe(0);
  });
});

describe("animation protocol", () => {
  const frame = () => {
    const blendshapes = createBlendshapeVector();
    blendshapes[BLENDSHAPE_INDEX.mouthSmileLeft] = 0.8;
    return {
      version: 1, playerSlot: 999, seq: 42, timestamp: 1_700_000_000_123.5,
      tracking: TrackingStatus.Tracking, state: AnimationState.Talking,
      headRotation: [0, 0.3826834, 0, 0.9238795] as [number, number, number, number],
      eye: [0.25, -0.5] as [number, number], blendshapes,
    };
  };

  it("round-trips within quantization error", () => {
    const bytes = encodeAnimationFrame(frame());
    expect(bytes.byteLength).toBe(ANIMATION_FRAME_BYTES);
    const d = decodeAnimationFrame(bytes);
    expect(d.seq).toBe(42);
    expect(d.playerSlot).toBe(999);
    expect(d.timestamp).toBe(1_700_000_000_123.5);
    expect(d.headRotation[1]).toBeCloseTo(0.3826834, 3);
    expect(d.eye![1]).toBeCloseTo(-0.5, 1);
    expect(d.blendshapes[BLENDSHAPE_INDEX.mouthSmileLeft]).toBeCloseTo(0.8, 2);
  });

  it("lets the server overwrite the sender slot", () => {
    const bytes = encodeAnimationFrame(frame());
    stampPlayerSlot(bytes, 3);
    expect(decodeAnimationFrame(bytes).playerSlot).toBe(3);
    expect(peekSeq(bytes)).toBe(42);
  });

  it("rejects malformed frames", () => {
    expect(() => decodeAnimationFrame(new Uint8Array(10))).toThrow(AnimationDecodeError);
    const bad = encodeAnimationFrame(frame());
    bad[0] = 9;
    expect(() => decodeAnimationFrame(bad)).toThrow(AnimationDecodeError);
    const badState = encodeAnimationFrame(frame());
    badState[17] = 200;
    expect(() => decodeAnimationFrame(badState)).toThrow(AnimationDecodeError);
  });

  it("orders wrapping sequence numbers", () => {
    expect(isSeqNewer(5, 4)).toBe(true);
    expect(isSeqNewer(4, 5)).toBe(false);
    expect(isSeqNewer(0, 0xffffffff)).toBe(true);
    expect(isSeqNewer(7, 7)).toBe(false);
  });
});

describe("OneEuroFilter", () => {
  it("smooths jitter at rest but follows a step change", () => {
    const f = new OneEuroFilter();
    let t = 0;
    let maxDev = 0;
    for (let i = 0; i < 60; i++) {
      t += 33;
      const out = f.filter(0.5 + (i % 2 ? 0.02 : -0.02), t);
      if (i > 10) maxDev = Math.max(maxDev, Math.abs(out - 0.5));
    }
    expect(maxDev).toBeLessThan(0.02);
    let out = 0;
    for (let i = 0; i < 15; i++) out = f.filter(1, (t += 33));
    expect(out).toBeGreaterThan(0.95);
  });
});

describe("sanitizeAvatarConfig", () => {
  it("clamps and drops invalid values", () => {
    const c = sanitizeAvatarConfig({
      skinTone: "red", hairstyle: "mohawk-of-doom", body: { height: 99 },
      accessories: ["watch", "watch", "<script>"], baseModel: "../../etc/passwd",
    });
    expect(c.skinTone).toMatch(/^#/);
    expect(c.hairstyle).toBe("side-part");
    expect(c.body.height).toBe(1);
    expect(c.accessories).toEqual(["watch"]);
    expect(c.baseModel).toBeNull();
    expect(sanitizeAvatarConfig({ baseModel: "girli" }).baseModel).toBe("girli");
    expect(sanitizeAvatarConfig({ baseModel: "not-in-catalog" }).baseModel).toBeNull();
    // Default: a realistic rigged character; an explicit null keeps the procedural avatar.
    expect(getAvatarModel(DEFAULT_AVATAR.baseModel)?.rigged).toBe(true);
    expect(sanitizeAvatarConfig({}).baseModel).toBe(DEFAULT_AVATAR.baseModel);
    expect(sanitizeAvatarConfig({ baseModel: null }).baseModel).toBeNull();
  });
});
