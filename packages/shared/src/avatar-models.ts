/**
 * Catalog of art-pipeline avatar models served from the web app at
 * /avatars/<id>.glb (converted with tools/asset-pipeline).
 *
 * `rigged` = has a humanoid skeleton (can sit at a table and turn its head).
 * `faceTracking` = has ARKit-named blendshapes (camera expressions apply).
 * Unrigged models are full-body statues: shown in the Character Studio and lobby,
 * while seated table views fall back to the procedural avatar.
 */
export interface AvatarModel {
  id: string;
  name: string;
  rigged: boolean;
  faceTracking: boolean;
  /** Where the asset came from, for licensing records. */
  source: string;
}

export const AVATAR_MODELS: readonly AvatarModel[] = [
  { id: "delicate-beauty", name: "Delicate Beauty", rigged: false, faceTracking: false, source: "Meshy AI (2026-07-17)" },
  { id: "girli", name: "Girli", rigged: false, faceTracking: false, source: "Meshy AI (2026-02-21)" },
  { id: "everyday-casual", name: "Everyday Casual", rigged: false, faceTracking: false, source: "Meshy AI (2026-01-29)" },
  { id: "ivory-royale", name: "Ivory Royale", rigged: false, faceTracking: false, source: "Meshy AI (2026-05-14)" },
  { id: "neon-kabukicho", name: "Neon Glamour", rigged: false, faceTracking: false, source: "Meshy AI (2026-12-17)" },
  { id: "tulip-enchantress", name: "Tulip Enchantress", rigged: false, faceTracking: false, source: "Meshy AI (2026-11-18)" },
  { id: "crimson-rose", name: "Crimson Rose", rigged: false, faceTracking: false, source: "Meshy AI (2026-12-01)" },
];

export function getAvatarModel(id: string | null | undefined): AvatarModel | undefined {
  return id ? AVATAR_MODELS.find((m) => m.id === id) : undefined;
}
