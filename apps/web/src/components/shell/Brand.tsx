import Link from "next/link";
import { t } from "@/i18n";

export function Brand({ compact = false }: { compact?: boolean }) {
  return (
    <Link href="/" className="group flex items-center gap-2.5" aria-label={`${t("brand.name")} — ${t("nav.lobby")}`}>
      <svg viewBox="0 0 512 512" className="h-8 w-8 shrink-0" aria-hidden>
        <rect width="512" height="512" rx="112" fill="#11161e" />
        <rect x="40" y="40" width="432" height="432" rx="88" fill="none" stroke="#c9a96e" strokeWidth="14" />
        <path d="M256 118c-24 40-96 82-96 138 0 34 26 58 58 58 14 0 26-5 36-12l-22 92h48l-22-92c10 7 22 12 36 12 32 0 58-24 58-58 0-56-72-98-96-138z" fill="#c9a96e" />
      </svg>
      {!compact && (
        <span className="flex flex-col leading-none">
          <span className="font-display text-base font-semibold tracking-wide">{t("brand.name")}</span>
          <span className="mt-0.5 text-[10px] uppercase tracking-[0.25em] text-champagne/80">{t("brand.tagline")}</span>
        </span>
      )}
    </Link>
  );
}
