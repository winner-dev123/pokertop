/** Arena catalog. Locations are fictional visual themes only — they imply nothing about where real-money play is lawful. */
export type ArenaId =
  | "manhattan-penthouse"
  | "tokyo-cyber-nexus"
  | "monte-carlo-royale"
  | "dubai-sky-palace"
  | "the-underground"
  | "world-championship"
  | "orbital-elite";

export interface ArenaDefinition {
  id: ArenaId;
  name: string;
  tagline: string;
  /** Key light color, accent color, ambient intensity — consumed by the environment engine. */
  lighting: { key: string; accent: string; ambient: number; timeOfDay: "day" | "dusk" | "night" | "space" };
  feltColor: string;
  /** Implemented in the current client build (others render with the shared fallback shell). */
  implemented: boolean;
}

export const ARENAS: readonly ArenaDefinition[] = [
  { id: "manhattan-penthouse", name: "The Manhattan Penthouse", tagline: "Above the city that never folds",
    lighting: { key: "#ffd9a8", accent: "#c9a96e", ambient: 0.35, timeOfDay: "night" }, feltColor: "#14634e", implemented: true },
  { id: "tokyo-cyber-nexus", name: "Tokyo Cyber Nexus", tagline: "Precision in neon",
    lighting: { key: "#cfe9ff", accent: "#38c8e8", ambient: 0.3, timeOfDay: "night" }, feltColor: "#102a3a", implemented: false },
  { id: "monte-carlo-royale", name: "Monte Carlo Royale", tagline: "Mediterranean prestige",
    lighting: { key: "#fff1d6", accent: "#c9a96e", ambient: 0.55, timeOfDay: "dusk" }, feltColor: "#1b4d3e", implemented: false },
  { id: "dubai-sky-palace", name: "Dubai Sky Palace", tagline: "Sunset over the dunes",
    lighting: { key: "#ffc58a", accent: "#d4af37", ambient: 0.5, timeOfDay: "dusk" }, feltColor: "#4a1f1f", implemented: false },
  { id: "the-underground", name: "The Underground", tagline: "Private. Intense. Invitation only.",
    lighting: { key: "#ffb36b", accent: "#b87333", ambient: 0.15, timeOfDay: "night" }, feltColor: "#1f3b2c", implemented: true },
  { id: "world-championship", name: "PokerTop World Championship", tagline: "Where legends are dealt",
    lighting: { key: "#ffffff", accent: "#c9a96e", ambient: 0.25, timeOfDay: "night" }, feltColor: "#0b0e13", implemented: false },
  { id: "orbital-elite", name: "Orbital Elite", tagline: "The highest stakes in orbit",
    lighting: { key: "#e6f0ff", accent: "#6aa8ff", ambient: 0.4, timeOfDay: "space" }, feltColor: "#1c2533", implemented: false },
];

export function getArena(id: string): ArenaDefinition | undefined {
  return ARENAS.find((a) => a.id === id);
}
