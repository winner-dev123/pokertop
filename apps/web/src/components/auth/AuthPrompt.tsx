"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { GuestLogin, isGuestLoginDisabled } from "@/components/shell/GuestLogin";
import { Button, Panel } from "@/components/ui/primitives";
import { t } from "@/i18n";

/** Signed-out call to action: accounts first, guest access only as a secondary dev option. */
export function AuthPrompt() {
  const [guest, setGuest] = useState(false);
  const [guestAvailable, setGuestAvailable] = useState(true);
  useEffect(() => setGuestAvailable(!isGuestLoginDisabled()), []);
  return (
    <div className="flex flex-col gap-3">
      <Panel className="flex flex-col gap-3 p-5">
        <h2 className="font-display text-lg font-medium">{t("auth.title")}</h2>
        <div className="flex flex-wrap gap-2">
          <Link href="/login" className="inline-flex h-10 items-center rounded-xl bg-champagne px-4 text-sm font-medium text-obsidian hover:bg-champagne-soft">{t("auth.signIn")}</Link>
          <Link href="/register" className="inline-flex h-10 items-center rounded-xl border border-white/10 bg-white/[0.04] px-4 text-sm hover:border-champagne/50">{t("auth.createAccount")}</Link>
          {!guest && guestAvailable && <Button variant="ghost" onClick={() => setGuest(true)}>{t("auth.tryGuest")}</Button>}
        </div>
      </Panel>
      {guest && <GuestLogin onUnavailable={() => { setGuest(false); setGuestAvailable(false); }} />}
    </div>
  );
}
