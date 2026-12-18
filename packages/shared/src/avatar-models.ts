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
  /**
   * Camera framing for close-ups, in model space (metres, model scaled to its height —
   * 1.70 m including hair for most, real height for scanned people): face centre x, eye height, and how far the nose tip sits in
   * front of the origin (models are centred on their full outline, so faces are
   * often forward or to the side). Measured from the converted mesh.
   */
  face: { x: number; eyeY: number; noseZ: number };
  /** Floor-length wide gown: seated, the legs stay uncrossed (crossing would tear the skirt). */
  gown?: boolean;
}

export const AVATAR_MODELS: readonly AvatarModel[] = [
  { id: "delicate-beauty", name: "Delicate Beauty", rigged: true, faceTracking: true, source: "Meshy AI (2026-07-17)", face: { x: 0.012, eyeY: 1.58, noseZ: 0.14 } },
  { id: "girli", name: "Girli", rigged: true, faceTracking: true, source: "Meshy AI (2026-02-21)", face: { x: 0.01, eyeY: 1.54, noseZ: 0.12 } },
  { id: "everyday-casual", name: "Everyday Casual", rigged: true, faceTracking: true, source: "Meshy AI (2026-01-29)", face: { x: 0.009, eyeY: 1.57, noseZ: 0.12 } },
  { id: "ivory-royale", name: "Ivory Royale", rigged: true, faceTracking: true, source: "Meshy AI (2026-05-14)", face: { x: 0.005, eyeY: 1.44, noseZ: 0.3 }, gown: true },
  { id: "neon-kabukicho", name: "Neon Glamour", rigged: true, faceTracking: true, source: "Meshy AI (2026-12-17)", face: { x: 0.11, eyeY: 1.49, noseZ: 0.22 } },
  { id: "tulip-enchantress", name: "Tulip Enchantress", rigged: true, faceTracking: true, source: "Meshy AI (2026-11-18)", face: { x: 0.002, eyeY: 1.58, noseZ: 0.32 }, gown: true },
  { id: "crimson-rose", name: "Crimson Rose", rigged: true, faceTracking: true, source: "Meshy AI (2026-12-01)", face: { x: 0.011, eyeY: 1.585, noseZ: 0.19 }, gown: true },
  { id: "tokyo-casual", name: "Tokyo Casual", rigged: true, faceTracking: true, source: "Studio E, Japanese 3D People Vol-00 (JPGV00_M01, photoscan)", face: { x: -0.003, eyeY: 1.6, noseZ: 0.14 } },
  { id: "city-executive", name: "City Executive", rigged: true, faceTracking: true, source: "Humano3D, Posed 0644985 Man (photoscan; carried bag removed)", face: { x: -0.113, eyeY: 1.616, noseZ: 0.04 } },
  { id: "noir-elegance", name: "Noir Elegance", rigged: true, faceTracking: true, source: "Supplied by project owner (lxh.glb, 2026-12-18)", face: { x: 0.013, eyeY: 1.556, noseZ: 0.08 } },
  { id: "azure-muse", name: "Azure Muse", rigged: true, faceTracking: true, source: "Supplied by project owner (dn.glb, 2026-12-18)", face: { x: 0.001, eyeY: 1.565, noseZ: 0.12 } },
  { id: "tartan-bloom", name: "Tartan Bloom", rigged: true, faceTracking: true, source: "Supplied by project owner (cute_asian_girl_3d_model, 2026-12-18)", face: { x: 0.001, eyeY: 1.556, noseZ: 0.13 } },
];

export function getAvatarModel(id: string | null | undefined): AvatarModel | undefined {
  return id ? AVATAR_MODELS.find((m) => m.id === id) : undefined;
}
