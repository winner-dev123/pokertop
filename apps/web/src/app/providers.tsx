"use client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MotionConfig } from "framer-motion";
import { type ReactNode, useEffect, useState } from "react";
import { defaultQuality } from "@/lib/graphics";
import { useSession } from "@/lib/stores/session";
import { useSettings } from "@/lib/stores/settings";
import { useReducedMotion } from "@/lib/useReducedMotion";

export function Providers({ children }: { children: ReactNode }) {
  const [queryClient] = useState(
    () => new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, refetchOnWindowFocus: false } } }),
  );

  useEffect(() => {
    const firstVisit = !localStorage.getItem("pokertop.settings");
    void Promise.all([useSession.persist.rehydrate(), useSettings.persist.rehydrate()]).then(() => {
      if (firstVisit) useSettings.getState().setGraphics(defaultQuality());
      useSession.setState({ hydrated: true });
      useSettings.setState({ hydrated: true });
    });
  }, []);

  const reduced = useReducedMotion();
  const pref = useSettings((s) => s.reducedMotion);
  useEffect(() => {
    document.documentElement.dataset.reducedMotion = pref === "on" ? "on" : "off";
  }, [pref]);

  return (
    <QueryClientProvider client={queryClient}>
      <MotionConfig reducedMotion={reduced ? "always" : "never"}>{children}</MotionConfig>
    </QueryClientProvider>
  );
}
