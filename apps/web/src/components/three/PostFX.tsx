"use client";
import { Bloom, EffectComposer, SMAA, Vignette } from "@react-three/postprocessing";
import { GRAPHICS_PROFILES } from "@/lib/graphics";
import { useSettings } from "@/lib/stores/settings";
import { useReducedMotion } from "@/lib/useReducedMotion";

/** Bloom + vignette on high; vignette only on medium; nothing on low / reduced motion. */
export function PostFX() {
  const quality = useSettings((s) => s.graphics);
  const reduced = useReducedMotion();
  const mode = GRAPHICS_PROFILES[quality].postEffects;
  if (mode === "none" || reduced) return null;
  if (mode === "light") {
    return (
      <EffectComposer multisampling={0}>
        <Vignette eskil={false} offset={0.25} darkness={0.55} />
      </EffectComposer>
    );
  }
  return (
    <EffectComposer multisampling={0}>
      <Bloom mipmapBlur intensity={0.55} luminanceThreshold={0.85} luminanceSmoothing={0.2} />
      <Vignette eskil={false} offset={0.25} darkness={0.6} />
      <SMAA />
    </EffectComposer>
  );
}
