"use client";
import { useSyncExternalStore } from "react";
import { useSettings } from "./stores/settings";

const QUERY = "(prefers-reduced-motion: reduce)";

function subscribe(cb: () => void): () => void {
  const mq = window.matchMedia(QUERY);
  mq.addEventListener("change", cb);
  return () => mq.removeEventListener("change", cb);
}

/** System preference, overridable in Settings → Accessibility. */
export function useReducedMotion(): boolean {
  const system = useSyncExternalStore(subscribe, () => window.matchMedia(QUERY).matches, () => false);
  const pref = useSettings((s) => s.reducedMotion);
  return pref === "on" ? true : pref === "off" ? false : system;
}
