import type { ReactNode } from "react";
import { Brand } from "@/components/shell/Brand";

export function AuthShell({ children }: { children: ReactNode }) {
  return (
    <main className="relative min-h-dvh bg-obsidian">
      <div aria-hidden className="pointer-events-none absolute inset-0 bg-[radial-gradient(70%_50%_at_70%_0%,rgba(201,169,110,0.12),transparent),radial-gradient(60%_50%_at_0%_100%,rgba(20,99,78,0.18),transparent)]" />
      <div className="relative mx-auto flex min-h-dvh max-w-md flex-col gap-6 px-4 py-8">
        <Brand />
        {children}
      </div>
    </main>
  );
}
