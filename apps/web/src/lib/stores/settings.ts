"use client";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { DEFAULT_TRACKING_SETTINGS, type TrackingSettings } from "../face/pipeline";
import type { GraphicsQuality } from "../graphics";

export type ReducedMotionPref = "system" | "on" | "off";

interface SettingsState {
  graphics: GraphicsQuality;
  tracking: TrackingSettings;
  sharingEnabled: boolean;
  reducedMotion: ReducedMotionPref;
  hydrated: boolean;
  setGraphics: (q: GraphicsQuality) => void;
  setTracking: (patch: Partial<TrackingSettings>) => void;
  setSharing: (v: boolean) => void;
  setReducedMotion: (v: ReducedMotionPref) => void;
}

export const useSettings = create<SettingsState>()(
  persist(
    (set) => ({
      graphics: "medium",
      tracking: DEFAULT_TRACKING_SETTINGS,
      sharingEnabled: false,
      reducedMotion: "system",
      hydrated: false,
      setGraphics: (graphics) => set({ graphics }),
      setTracking: (patch) => set((s) => ({ tracking: { ...s.tracking, ...patch } })),
      setSharing: (sharingEnabled) => set({ sharingEnabled }),
      setReducedMotion: (reducedMotion) => set({ reducedMotion }),
    }),
    {
      name: "pokertop.settings",
      version: 1,
      storage: createJSONStorage(() => localStorage),
      partialize: (s) => ({ graphics: s.graphics, tracking: s.tracking, sharingEnabled: s.sharingEnabled, reducedMotion: s.reducedMotion }),
      skipHydration: true,
    },
  ),
);
