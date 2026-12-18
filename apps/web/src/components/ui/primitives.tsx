"use client";
import { AnimatePresence, motion } from "framer-motion";
import {
  type ButtonHTMLAttributes, type HTMLAttributes, type ReactNode, useEffect, useId, useRef,
} from "react";
import { t } from "@/i18n";

export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

type Variant = "primary" | "secondary" | "ghost" | "danger";

export function Button({ variant = "secondary", size = "md", className, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: "sm" | "md" | "lg" }) {
  const base = "inline-flex items-center justify-center gap-2 rounded-xl font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45 select-none";
  const sizes = { sm: "h-8 px-3 text-xs", md: "h-10 px-4 text-sm", lg: "h-12 px-6 text-base" }[size];
  const variants: Record<Variant, string> = {
    primary: "bg-champagne text-obsidian hover:bg-champagne-soft disabled:hover:bg-champagne",
    secondary: "border border-white/10 bg-white/[0.04] text-platinum hover:border-champagne/50 hover:bg-white/[0.07]",
    ghost: "text-platinum/80 hover:bg-white/[0.06] hover:text-platinum",
    danger: "border border-danger/40 bg-danger/10 text-danger hover:bg-danger/20",
  };
  return <button type="button" className={cx(base, sizes, variants[variant], className)} {...rest} />;
}

export function Panel({ className, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cx("glass rounded-2xl", className)} {...rest} />;
}

export function SectionTitle({ children, className }: { children: ReactNode; className?: string }) {
  return <h2 className={cx("font-display text-xs font-medium uppercase tracking-[0.2em] text-champagne", className)}>{children}</h2>;
}

export function Slider({ label, value, min = -1, max = 1, step = 0.01, onChange, disabled, format }: {
  label: string; value: number; min?: number; max?: number; step?: number; onChange: (v: number) => void; disabled?: boolean; format?: (v: number) => string;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between text-xs">
        <label htmlFor={id} className="text-platinum/75">{label}</label>
        <span className="font-mono text-platinum/55 tabular-nums">{format ? format(value) : value.toFixed(2)}</span>
      </div>
      <input id={id} type="range" min={min} max={max} step={step} value={value} disabled={disabled}
        onChange={(e) => onChange(Number(e.target.value))} className="w-full disabled:opacity-40" />
    </div>
  );
}

export function Toggle({ label, checked, onChange, disabled, hint }: { label: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; hint?: string }) {
  const id = useId();
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="min-w-0">
        <label htmlFor={id} className={cx("text-sm", disabled && "opacity-50")}>{label}</label>
        {hint && <p className="mt-0.5 text-xs text-platinum/55">{hint}</p>}
      </div>
      <button id={id} type="button" role="switch" aria-checked={checked} disabled={disabled} onClick={() => onChange(!checked)}
        className={cx("relative mt-0.5 h-6 w-11 shrink-0 rounded-full border transition-colors disabled:opacity-40",
          checked ? "border-champagne/60 bg-champagne/30" : "border-white/15 bg-white/5")}>
        <span className={cx("absolute top-0.5 h-4.5 w-4.5 rounded-full transition-all", checked ? "left-[22px] bg-champagne" : "left-0.5 bg-platinum/60")} />
      </button>
    </div>
  );
}

export function Segmented<T extends string>({ label, value, options, onChange }: {
  label: string; value: T; options: Array<{ value: T; label: string; disabled?: boolean }>; onChange: (v: T) => void;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-1 rounded-xl border border-white/10 bg-black/20 p-1">
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={o.value === value} disabled={o.disabled}
          onClick={() => onChange(o.value)}
          className={cx("flex-1 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-40",
            o.value === value ? "bg-champagne text-obsidian" : "text-platinum/75 hover:bg-white/5")}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Badge({ tone = "neutral", children, className }: { tone?: "neutral" | "gold" | "emerald" | "cyan" | "danger"; children: ReactNode; className?: string }) {
  const tones = {
    neutral: "border-white/10 bg-white/5 text-platinum/75",
    gold: "border-champagne/40 bg-champagne/10 text-champagne",
    emerald: "border-royal/60 bg-royal/25 text-[#7fd9b9]",
    cyan: "border-digital/40 bg-digital/10 text-digital",
    danger: "border-danger/40 bg-danger/10 text-danger",
  };
  return <span className={cx("inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium", tones[tone], className)}>{children}</span>;
}

export function Dot({ tone }: { tone: "on" | "off" | "warn" | "error" }) {
  const c = { on: "bg-[#3ddc97]", off: "bg-platinum/30", warn: "bg-champagne", error: "bg-danger" }[tone];
  return <span aria-hidden className={cx("inline-block h-2 w-2 rounded-full", c, tone === "on" && "shadow-[0_0_8px_#3ddc97]")} />;
}

/** Accessible modal dialog: focus moves in, Escape closes, focus returns on close. */
export function Modal({ open, onClose, title, children, wide }: { open: boolean; onClose: () => void; title: string; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    const t0 = setTimeout(() => ref.current?.querySelector<HTMLElement>("button, [href], input, select, textarea")?.focus(), 30);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => {
      clearTimeout(t0);
      window.removeEventListener("keydown", onKey);
      prev?.focus?.();
    };
  }, [open, onClose]);
  return (
    <AnimatePresence>
      {open && (
        <motion.div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
          initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
          <motion.div ref={ref} role="dialog" aria-modal="true" aria-labelledby={titleId}
            className={cx("glass max-h-[90dvh] w-full overflow-y-auto rounded-2xl p-6", wide ? "max-w-2xl" : "max-w-md")}
            initial={{ y: 16, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 8, opacity: 0 }}>
            <div className="mb-4 flex items-start justify-between gap-4">
              <h2 id={titleId} className="font-display text-lg font-medium">{title}</h2>
              <Button variant="ghost" size="sm" onClick={onClose} aria-label={t("common.close")}>✕</Button>
            </div>
            {children}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

export function ColorField({ label, value, onChange, swatches }: { label: string; value: string; onChange: (v: string) => void; swatches: string[] }) {
  const id = useId();
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1 text-xs text-platinum/75">{label}</legend>
      <div className="flex flex-wrap items-center gap-2">
        {swatches.map((s) => (
          <button key={s} type="button" aria-label={`${label} ${s}`} aria-pressed={value.toLowerCase() === s.toLowerCase()}
            onClick={() => onChange(s)} style={{ background: s }}
            className={cx("h-7 w-7 rounded-full border-2 transition-transform hover:scale-110",
              value.toLowerCase() === s.toLowerCase() ? "border-champagne" : "border-white/15")} />
        ))}
        <label htmlFor={id} className="sr-only">{`${label}: ${t("studio.customColor")}`}</label>
        <input id={id} type="color" value={value} onChange={(e) => onChange(e.target.value)}
          className="h-7 w-10 cursor-pointer rounded border border-white/15 bg-transparent" title={t("studio.customColor")} />
      </div>
    </fieldset>
  );
}

export function Spinner({ label }: { label?: string }) {
  return (
    <span role="status" className="inline-flex items-center gap-2 text-sm text-platinum/70">
      <span aria-hidden className="h-4 w-4 animate-spin rounded-full border-2 border-champagne/30 border-t-champagne" />
      {label ?? t("common.loading")}
    </span>
  );
}
