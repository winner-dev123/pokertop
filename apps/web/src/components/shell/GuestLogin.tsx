"use client";
import { useEffect, useId, useState } from "react";
import { Button, Panel } from "@/components/ui/primitives";
import { t } from "@/i18n";
import { ApiError } from "@/lib/api/client";
import { useGuestLogin } from "@/lib/api/hooks";

const GUEST_DISABLED_KEY = "pokertop.guestDisabled";

/** True once the API has told us (404) that guest login is disabled. */
export function isGuestLoginDisabled(): boolean {
  return typeof window !== "undefined" && sessionStorage.getItem(GUEST_DISABLED_KEY) === "1";
}

export function GuestLogin({ className, onUnavailable }: { className?: string; onUnavailable?: () => void }) {
  const id = useId();
  const [nick, setNick] = useState("");
  const login = useGuestLogin();
  const disabled = login.error instanceof ApiError && login.error.status === 404;
  useEffect(() => {
    if (disabled) {
      sessionStorage.setItem(GUEST_DISABLED_KEY, "1");
      onUnavailable?.();
    }
  }, [disabled, onUnavailable]);
  const valid = nick.trim().length >= 3 && nick.trim().length <= 20;
  const err = login.error;
  return (
    <Panel className={`p-5 ${className ?? ""}`}>
      <h3 className="font-display text-base font-medium">{t("auth.guestTitle")}</h3>
      <p className="mt-1 text-sm text-platinum/65">{t("auth.subtitle")}</p>
      <form className="mt-4 flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); if (valid) login.mutate(nick.trim()); }}>
        <label htmlFor={id} className="text-xs text-platinum/70">{t("auth.nickname")}</label>
        <input id={id} value={nick} onChange={(e) => setNick(e.target.value)} maxLength={20} autoComplete="nickname"
          aria-describedby={`${id}-hint`}
          className="h-11 rounded-xl border border-white/12 bg-obsidian/60 px-3 text-sm outline-none focus:border-champagne/60" />
        <p id={`${id}-hint`} className="text-xs text-platinum/50">{t("auth.nicknameHint")}</p>
        <Button type="submit" variant="primary" disabled={!valid || login.isPending}>
          {login.isPending ? t("auth.submitting") : t("auth.submit")}
        </Button>
        {err && (
          <p role="alert" className="text-xs text-danger">
            {err instanceof ApiError && err.unreachable ? t("api.unreachable") : err.message}
          </p>
        )}
        <p className="text-[11px] text-platinum/40">{t("auth.devNotice")}</p>
      </form>
    </Panel>
  );
}
