import { ARKIT_BLENDSHAPES } from "@pokertop/shared";

const LOWER_TO_INDEX = new Map<string, number>(ARKIT_BLENDSHAPES.map((n, i) => [n.toLowerCase(), i]));

/**
 * Map a GLB morph target name onto an ARKit blendshape index, tolerating common
 * exporter conventions:
 *   "blendShape1.jawOpen", "Face.jawOpen", "BS_jawOpen", "ARKit_jawOpen",
 *   "eyeBlink_L" / "eyeBlink.R" / "EyeBlinkLeft", case differences.
 * Returns undefined for names that don't correspond to an ARKit shape.
 */
export function arkitIndexForMorph(rawName: string): number | undefined {
  let name = rawName.trim();
  // Keep only the part after the last "." or "|" (Maya/Blender namespace prefixes)
  // unless that would leave a bare side suffix like "L"/"R".
  const sep = Math.max(name.lastIndexOf("."), name.lastIndexOf("|"));
  if (sep >= 0) {
    const tail = name.slice(sep + 1);
    if (/^(l|r|left|right)$/i.test(tail)) name = name.slice(0, sep) + "_" + tail;
    else name = tail;
    // Drop any remaining namespace ("Face|browDown_R" → "browDown_R").
    name = name.slice(Math.max(name.lastIndexOf("."), name.lastIndexOf("|")) + 1);
  }
  name = name.replace(/^(bs|arkit|blendshape\d*|shape|morph)[_\-:]/i, "");
  let lower = name.toLowerCase();
  const direct = LOWER_TO_INDEX.get(lower);
  if (direct !== undefined) return direct;
  // Side suffix variants: _L, _R, -l, .r, Left/Right after separator.
  const m = /^(.*?)[_\-.]?(l|r|left|right)$/i.exec(lower);
  if (m && m[1]) {
    const side = m[2]!.startsWith("l") ? "left" : "right";
    lower = m[1].replace(/[_\-.]+$/, "") + side;
    return LOWER_TO_INDEX.get(lower);
  }
  return undefined;
}

/** Build a dictionary-index → ARKit-index lookup for one mesh's morphTargetDictionary. */
export function buildMorphMap(dict: Record<string, number>): Array<[morphIndex: number, arkitIndex: number]> {
  const pairs: Array<[number, number]> = [];
  for (const [name, morphIndex] of Object.entries(dict)) {
    const ar = arkitIndexForMorph(name);
    if (ar !== undefined) pairs.push([morphIndex, ar]);
  }
  return pairs;
}
