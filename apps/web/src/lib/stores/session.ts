"use client";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

export interface Player {
  id: string;
  nickname: string;
  currency: string;
  /** Present on GET /api/me; empty for ordinary players. */
  staffRoles?: string[];
}

interface SessionState {
  token: string | null;
  player: Player | null;
  hydrated: boolean;
  setSession: (token: string, player: Player) => void;
  setPlayer: (player: Player) => void;
  clear: () => void;
}

export const useSession = create<SessionState>()(
  persist(
    (set) => ({
      token: null,
      player: null,
      hydrated: false,
      setSession: (token, player) => set({ token, player }),
      setPlayer: (player) => set({ player }),
      clear: () => set({ token: null, player: null }),
    }),
    {
      name: "pokertop.session",
      storage: createJSONStorage(() => localStorage),
      partialize: (s) => ({ token: s.token, player: s.player }),
      // Rehydrated explicitly on the client (see Providers) to avoid SSR hydration mismatches.
      skipHydration: true,
    },
  ),
);
