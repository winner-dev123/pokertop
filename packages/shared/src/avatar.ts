import { getAvatarModel } from "./avatar-models.js";

/**
 * Avatar customization document. Stored server-side per player and rendered by
 * the client. Every field is validated/clamped so a malicious client can't push
 * values that break the rig (e.g. extreme body scaling).
 */

export const OUTFITS = [
  "casual", "hoodie", "sportswear", "business-casual", "formal-suit", "evening", "streetwear", "premium",
] as const;
export const HAIRSTYLES = ["buzz", "short", "side-part", "curly", "long", "bun", "bald"] as const;
export const FACIAL_HAIR = ["none", "stubble", "goatee", "full-beard", "moustache"] as const;
export const ACCESSORIES = ["glasses", "sunglasses", "watch", "earrings", "cap", "fedora", "necklace"] as const;

export type Outfit = (typeof OUTFITS)[number];
export type Hairstyle = (typeof HAIRSTYLES)[number];
export type FacialHair = (typeof FACIAL_HAIR)[number];
export type Accessory = (typeof ACCESSORIES)[number];

export interface AvatarConfig {
  version: 1;
  /** Optional GLB asset id from the avatar asset catalog; null = procedural base body. */
  baseModel: string | null;
  skinTone: string;
  eyeColor: string;
  hairColor: string;
  hairstyle: Hairstyle;
  facialHair: FacialHair;
  freckles: number;
  /** Face shape morph weights in [-1, 1]. */
  face: {
    jawWidth: number; chin: number; cheekbones: number; foreheadHeight: number;
    noseWidth: number; noseLength: number; eyeSize: number; eyeTilt: number;
    browHeight: number; lipFullness: number;
  };
  /** Body proportions in [-1, 1]; mapped to rig-safe scale ranges by the renderer. */
  body: { height: number; shoulderWidth: number; build: number };
  outfit: Outfit;
  outfitPrimary: string;
  outfitSecondary: string;
  accessories: Accessory[];
}

export const DEFAULT_AVATAR: AvatarConfig = {
  version: 1,
  // New players start as a realistic rigged digital human; `null` (the stylized procedural avatar)
  // stays available as an explicit choice in the studio.
  baseModel: "everyday-casual",
  skinTone: "#c68e6a",
  eyeColor: "#4a3426",
  hairColor: "#2b1d14",
  hairstyle: "side-part",
  facialHair: "stubble",
  freckles: 0,
  face: {
    jawWidth: 0, chin: 0, cheekbones: 0, foreheadHeight: 0, noseWidth: 0,
    noseLength: 0, eyeSize: 0, eyeTilt: 0, browHeight: 0, lipFullness: 0,
  },
  body: { height: 0, shoulderWidth: 0, build: 0 },
  outfit: "business-casual",
  outfitPrimary: "#171d26",
  outfitSecondary: "#e9edf2",
  accessories: ["watch"],
};

const HEX = /^#[0-9a-fA-F]{6}$/;
const ASSET_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;

function color(v: unknown, fallback: string): string {
  return typeof v === "string" && HEX.test(v) ? v.toLowerCase() : fallback;
}
function unit(v: unknown, fallback = 0): number {
  return typeof v === "number" && Number.isFinite(v) ? Math.max(-1, Math.min(1, v)) : fallback;
}
function oneOf<T extends string>(list: readonly T[], v: unknown, fallback: T): T {
  return typeof v === "string" && (list as readonly string[]).includes(v) ? (v as T) : fallback;
}

/** Coerce untrusted input into a valid AvatarConfig (never throws). */
export function sanitizeAvatarConfig(input: unknown): AvatarConfig {
  const i = (typeof input === "object" && input !== null ? input : {}) as Record<string, any>;
  const d = DEFAULT_AVATAR;
  const face = (i.face ?? {}) as Record<string, unknown>;
  const body = (i.body ?? {}) as Record<string, unknown>;
  const acc = Array.isArray(i.accessories) ? i.accessories : d.accessories;
  return {
    version: 1,
    // Only catalog ids: a client can't point other players' browsers at arbitrary asset paths.
    baseModel: i.baseModel === undefined ? d.baseModel
      : typeof i.baseModel === "string" && ASSET_ID.test(i.baseModel) && getAvatarModel(i.baseModel) ? i.baseModel : null,
    skinTone: color(i.skinTone, d.skinTone),
    eyeColor: color(i.eyeColor, d.eyeColor),
    hairColor: color(i.hairColor, d.hairColor),
    hairstyle: oneOf(HAIRSTYLES, i.hairstyle, d.hairstyle),
    facialHair: oneOf(FACIAL_HAIR, i.facialHair, d.facialHair),
    freckles: Math.max(0, unit(i.freckles, 0)),
    face: Object.fromEntries(
      Object.keys(d.face).map((k) => [k, unit(face[k])]),
    ) as AvatarConfig["face"],
    body: {
      height: unit(body.height),
      shoulderWidth: unit(body.shoulderWidth),
      build: unit(body.build),
    },
    outfit: oneOf(OUTFITS, i.outfit, d.outfit),
    outfitPrimary: color(i.outfitPrimary, d.outfitPrimary),
    outfitSecondary: color(i.outfitSecondary, d.outfitSecondary),
    accessories: [...new Set(acc.filter((a: unknown): a is Accessory => (ACCESSORIES as readonly unknown[]).includes(a)))],
  };
}
