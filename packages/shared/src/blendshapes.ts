/**
 * The canonical 52 ARKit-compatible facial blendshape names.
 * Index order is part of the animation wire protocol — never reorder; append only
 * with a protocol version bump.
 */
export const ARKIT_BLENDSHAPES = [
  "eyeBlinkLeft", "eyeLookDownLeft", "eyeLookInLeft", "eyeLookOutLeft", "eyeLookUpLeft", "eyeSquintLeft", "eyeWideLeft",
  "eyeBlinkRight", "eyeLookDownRight", "eyeLookInRight", "eyeLookOutRight", "eyeLookUpRight", "eyeSquintRight", "eyeWideRight",
  "jawForward", "jawLeft", "jawRight", "jawOpen",
  "mouthClose", "mouthFunnel", "mouthPucker", "mouthLeft", "mouthRight",
  "mouthSmileLeft", "mouthSmileRight", "mouthFrownLeft", "mouthFrownRight",
  "mouthDimpleLeft", "mouthDimpleRight", "mouthStretchLeft", "mouthStretchRight",
  "mouthRollLower", "mouthRollUpper", "mouthShrugLower", "mouthShrugUpper",
  "mouthPressLeft", "mouthPressRight", "mouthLowerDownLeft", "mouthLowerDownRight",
  "mouthUpperUpLeft", "mouthUpperUpRight",
  "browDownLeft", "browDownRight", "browInnerUp", "browOuterUpLeft", "browOuterUpRight",
  "cheekPuff", "cheekSquintLeft", "cheekSquintRight",
  "noseSneerLeft", "noseSneerRight",
  "tongueOut",
] as const;

export type BlendshapeName = (typeof ARKIT_BLENDSHAPES)[number];
export const BLENDSHAPE_COUNT = ARKIT_BLENDSHAPES.length; // 52

export const BLENDSHAPE_INDEX: Readonly<Record<BlendshapeName, number>> = Object.freeze(
  Object.fromEntries(ARKIT_BLENDSHAPES.map((n, i) => [n, i])) as Record<BlendshapeName, number>,
);

/** A dense coefficient vector, one value in [0,1] per ARKIT_BLENDSHAPES entry. */
export type BlendshapeVector = Float32Array;

export function createBlendshapeVector(): BlendshapeVector {
  return new Float32Array(BLENDSHAPE_COUNT);
}

/**
 * Map named scores (e.g. MediaPipe `categories`) into a dense vector.
 * Unknown names (MediaPipe's `_neutral`) are ignored; missing ones (MediaPipe has
 * no `tongueOut`) stay 0.
 */
export function blendshapesFromNamed(
  entries: Iterable<{ categoryName: string; score: number }>,
  out: BlendshapeVector = createBlendshapeVector(),
): BlendshapeVector {
  for (const { categoryName, score } of entries) {
    const idx = (BLENDSHAPE_INDEX as Record<string, number | undefined>)[categoryName];
    if (idx !== undefined) out[idx] = clamp01(score);
  }
  return out;
}

export function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : Number.isFinite(v) ? v : 0;
}
