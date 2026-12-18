import { AVATAR_MODELS, type AvatarConfig, DEFAULT_AVATAR, sanitizeAvatarConfig } from "@pokertop/shared";
import { seededRng } from "../rng";

export const SKIN_TONES = ["#f3d7c4", "#e8bc9c", "#d7a27e", "#c68e6a", "#a8704e", "#875538", "#633b26", "#45281a"];
export const HAIR_COLORS = ["#0e0b09", "#2b1d14", "#4e3320", "#7a5534", "#b08a57", "#d8c08f", "#9c4a26", "#a9a9a9"];
export const EYE_COLORS = ["#3a2618", "#4a3426", "#6b4a2b", "#2f5a7a", "#4f6b3a", "#5d6b73", "#7a5a2a"];
export const OUTFIT_COLORS = ["#171d26", "#0b0e13", "#e9edf2", "#14634e", "#2b3a4f", "#4a1f2b", "#c9a96e", "#5a5f69", "#38c8e8", "#7a3b2e"];

export type PresetId = "classic" | "executive" | "street" | "evening" | "athlete";

export const PRESETS: Record<PresetId, AvatarConfig> = {
  classic: DEFAULT_AVATAR,
  executive: sanitizeAvatarConfig({
    ...DEFAULT_AVATAR, outfit: "formal-suit", outfitPrimary: "#1b2230", outfitSecondary: "#e9edf2",
    hairstyle: "short", facialHair: "none", hairColor: "#4e3320", skinTone: "#e8bc9c", accessories: ["watch", "glasses"],
    face: { ...DEFAULT_AVATAR.face, jawWidth: 0.3, chin: 0.2 }, body: { height: 0.3, shoulderWidth: 0.3, build: 0 },
  }),
  street: sanitizeAvatarConfig({
    ...DEFAULT_AVATAR, outfit: "streetwear", outfitPrimary: "#2b3a4f", outfitSecondary: "#c9a96e",
    hairstyle: "curly", facialHair: "goatee", hairColor: "#0e0b09", skinTone: "#875538", accessories: ["necklace", "earrings"],
  }),
  evening: sanitizeAvatarConfig({
    ...DEFAULT_AVATAR, outfit: "evening", outfitPrimary: "#4a1f2b", outfitSecondary: "#c9a96e",
    hairstyle: "long", facialHair: "none", hairColor: "#2b1d14", skinTone: "#d7a27e", eyeColor: "#2f5a7a",
    accessories: ["earrings", "necklace"], face: { ...DEFAULT_AVATAR.face, jawWidth: -0.6, lipFullness: 0.4, eyeSize: 0.3, cheekbones: 0.3 },
    body: { height: -0.3, shoulderWidth: -0.6, build: -0.4 },
  }),
  athlete: sanitizeAvatarConfig({
    ...DEFAULT_AVATAR, outfit: "sportswear", outfitPrimary: "#14634e", outfitSecondary: "#e9edf2",
    hairstyle: "buzz", facialHair: "stubble", skinTone: "#633b26", accessories: ["watch"],
    body: { height: 0.5, shoulderWidth: 0.7, build: 0.6 },
  }),
};

/**
 * Deterministic stand-in look for other players. The realtime roster carries no
 * avatar documents yet, so remote players get a stable, seed-varied preset.
 */
export function standInAvatar(playerId: string): AvatarConfig {
  const r = seededRng(playerId);
  const ids = Object.keys(PRESETS) as PresetId[];
  const base = PRESETS[ids[Math.floor(r() * ids.length)]!];
  const pick = <T,>(a: readonly T[]) => a[Math.floor(r() * a.length)]!;
  return sanitizeAvatarConfig({
    ...base,
    skinTone: pick(SKIN_TONES),
    hairColor: pick(HAIR_COLORS),
    eyeColor: pick(EYE_COLORS),
    freckles: r() < 0.2 ? 0.4 + r() * 0.5 : 0,
  });
}

/**
 * Look for a play-table bot: one of the rigged catalog characters (so bots walk in, sit and emote
 * like everyone else). Bot ids end in a running number, so consecutive bots get different models.
 */
export function botAvatar(botId: string): AvatarConfig {
  const n = Number(botId.slice(botId.lastIndexOf(":") + 1)); // NaN for player UUIDs → hash only
  const rigged = AVATAR_MODELS.filter((m) => m.rigged);
  const r = seededRng(botId);
  const offset = Math.floor(r() * rigged.length);
  const model = rigged[((Number.isFinite(n) ? n : 0) + offset) % rigged.length]!;
  return sanitizeAvatarConfig({ ...standInAvatar(botId), baseModel: model.id });
}
