export type GraphicsQuality = "low" | "medium" | "high";

export interface GraphicsProfile {
  dpr: [number, number];
  shadows: boolean;
  shadowMapSize: number;
  /** 0 disables the planar reflector (falls back to a glossy standard material). */
  reflectorResolution: number;
  postEffects: "none" | "light" | "full";
  antialias: boolean;
  skylineDensity: number;
  avatarDetail: "low" | "high";
}

export const GRAPHICS_PROFILES: Record<GraphicsQuality, GraphicsProfile> = {
  low: { dpr: [1, 1], shadows: false, shadowMapSize: 512, reflectorResolution: 0, postEffects: "none", antialias: false, skylineDensity: 0.45, avatarDetail: "low" },
  medium: { dpr: [1, 1.5], shadows: true, shadowMapSize: 1024, reflectorResolution: 512, postEffects: "light", antialias: true, skylineDensity: 0.75, avatarDetail: "high" },
  high: { dpr: [1, 2], shadows: true, shadowMapSize: 2048, reflectorResolution: 1024, postEffects: "full", antialias: true, skylineDensity: 1, avatarDetail: "high" },
};

/** Coarse device heuristic for the first visit; the user can always override. */
export function defaultQuality(): GraphicsQuality {
  if (typeof window === "undefined") return "medium";
  const coarse = window.matchMedia?.("(pointer: coarse)").matches;
  const small = Math.min(window.screen.width, window.screen.height) < 820;
  const cores = navigator.hardwareConcurrency ?? 4;
  if (coarse && small) return "low";
  if (cores >= 8 && !coarse) return "high";
  return "medium";
}
