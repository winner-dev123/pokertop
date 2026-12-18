"use client";
import { type InputHTMLAttributes, useId, useState } from "react";
import { Button, Panel, SectionTitle, cx } from "@/components/ui/primitives";
import { t } from "@/i18n";
import { ApiError } from "@/lib/api/client";
import { useDevOutbox } from "@/lib/api/hooks";

export function Field({ label, error, hint, className, ...input }: InputHTMLAttributes<HTMLInputElement> & { label: string; error?: string | null; hint?: string }) {
  const id = useId();
  return (
    <div className={cx("flex flex-col gap-1", className)}>
      <label htmlFor={id} className="text-xs text-platinum/70">{label}</label>
      <input id={id} aria-invalid={!!error} aria-describedby={error ? `${id}-err` : hint ? `${id}-hint` : undefined} {...input}
        className="h-11 rounded-xl border border-white/12 bg-obsidian/60 px-3 text-sm outline-none focus:border-champagne/60 aria-[invalid=true]:border-danger/60" />
      {hint && !error && <p id={`${id}-hint`} className="text-[11px] text-platinum/45">{hint}</p>}
      {error && <p id={`${id}-err`} className="text-[11px] text-danger">{error}</p>}
    </div>
  );
}

export function PasswordField({ label, error, hint, autoComplete, value, onChange }: {
  label: string; error?: string | null; hint?: string; autoComplete: "current-password" | "new-password"; value: string; onChange: (v: string) => void;
}) {
  const id = useId();
  const [show, setShow] = useState(false);
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-xs text-platinum/70">{label}</label>
      <div className="flex items-center gap-2 rounded-xl border border-white/12 bg-obsidian/60 pr-1 focus-within:border-champagne/60">
        <input id={id} type={show ? "text" : "password"} autoComplete={autoComplete} value={value} onChange={(e) => onChange(e.target.value)}
          aria-invalid={!!error} aria-describedby={error ? `${id}-err` : hint ? `${id}-hint` : undefined}
          className="h-11 min-w-0 flex-1 bg-transparent px-3 text-sm outline-none" />
        <Button size="sm" variant="ghost" onClick={() => setShow((s) => !s)} aria-pressed={show} aria-controls={id}>
          {show ? t("auth.hidePassword") : t("auth.showPassword")}
        </Button>
      </div>
      {hint && !error && <p id={`${id}-hint`} className="text-[11px] text-platinum/45">{hint}</p>}
      {error && <p id={`${id}-err`} className="text-[11px] text-danger">{error}</p>}
    </div>
  );
}

export function apiErrorText(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.unreachable) return t("api.unreachable");
    if (err.status === 429) return t("auth.rateLimited");
    return err.message || t("api.error");
  }
  return t("api.error");
}

/** Lists the API's dev outbox when (and only when) the endpoint answers 200. */
export function DevMailbox() {
  const outbox = useDevOutbox();
  if (!outbox.isSuccess) return null;
  // The API returns newest first; keep the most recent five.
  const messages = outbox.data.messages.slice(0, 5);
  return (
    <Panel className="border-dashed p-4 text-xs">
      <SectionTitle className="text-digital">{t("auth.devMailbox")}</SectionTitle>
      <p className="mt-1 text-platinum/50">{t("auth.devMailboxHint")}</p>
      {messages.length === 0 ? (
        <p className="mt-3 text-platinum/60">{t("auth.devMailboxEmpty")}</p>
      ) : (
        <ul className="mt-3 flex flex-col gap-2">
          {messages.map((m, i) => (
            <li key={`${m.sentAt}-${i}`} className="rounded-lg border border-white/8 bg-black/25 p-2">
              <div className="flex justify-between gap-2 text-platinum/70">
                <span className="truncate">{m.to}</span>
                <time dateTime={m.sentAt} className="shrink-0 text-platinum/45">{new Date(m.sentAt).toLocaleTimeString("en-US")}</time>
              </div>
              <div className="truncate text-platinum">{m.subject}</div>
              {m.link && <a href={m.link} className="mt-1 inline-block text-digital underline-offset-2 hover:underline">{t("auth.openLink")}</a>}
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
