"use client";
import { formatMinor, isKnownCurrency } from "@pokertop/shared";
import { useId, useState } from "react";
import { Badge, Button, SectionTitle, Spinner, cx } from "@/components/ui/primitives";
import { type MessageKey, t } from "@/i18n";
import { ApiError } from "@/lib/api/client";
import { useResponsibleGaming, useSelfExclude, useSetStakeLimit } from "@/lib/api/hooks";
import { minorToMajorString, parseMajorToMinor } from "@/lib/money";
import {
  type StakeLimit, EXCLUSION_DURATIONS, type ExclusionDuration, type ExclusionState, LIMIT_PERIODS, type LimitPeriod,
  isExclusionActive, limitChangeTiming, supportOrganizations,
} from "@/lib/responsibleGaming";
import { useSession } from "@/lib/stores/session";

const fmtDate = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });
};
const money = (minor: number, currency: string) => (isKnownCurrency(currency) ? formatMinor(minor, currency) : `${minor} ${currency}`);

export function ExclusionNotice({ exclusion }: { exclusion: ExclusionState }) {
  const text = exclusion.endsAt === null
    ? t("rg.activePermanent")
    : t(exclusion.kind === "cool_off" ? "rg.activeCoolOff" : "rg.activeExclusion", { when: fmtDate(exclusion.endsAt) });
  return (
    <div role="status" className="rounded-xl border border-champagne/40 bg-champagne/10 p-4">
      <p className="font-medium text-champagne">{text}</p>
      <p className="mt-1 text-sm text-platinum/70">{t("rg.activeNote")}</p>
    </div>
  );
}

function LimitRow({ period, entry, currency }: { period: LimitPeriod; entry: StakeLimit | undefined; currency: string }) {
  const id = useId();
  const current = entry?.limit ?? null;
  const cur = entry?.currency ?? currency;
  const [draft, setDraft] = useState(current !== null ? minorToMajorString(current, cur) : "");
  const [error, setError] = useState<string | null>(null);
  const setLimit = useSetStakeLimit();
  const parsed = draft.trim() ? parseMajorToMinor(draft, cur) : null;
  const nextValue = parsed && parsed.ok ? parsed.minor : null;
  const timing = parsed?.ok ? limitChangeTiming(current, nextValue) : "none";
  const periodLabel = t(`rg.period.${period}` as MessageKey);

  const submit = (amount: number | null) => {
    setError(null);
    setLimit.mutate({ period, amount }, {
      onError: (e) => setError(e instanceof ApiError && e.status === 400 ? e.message : t("rg.saveFailed")),
    });
  };

  return (
    <li className="rounded-xl border border-white/8 bg-black/20 p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="font-medium">{periodLabel}</span>
        <span className="font-mono text-xs text-platinum/60 tabular-nums">
          {current !== null
            ? t("rg.used", { used: money(entry?.used ?? 0, cur), limit: money(current, cur) })
            : entry ? t("rg.usedNoLimit", { used: money(entry.used, cur) }) : t("rg.noLimit")}
        </span>
      </div>
      {entry?.pending && (
        <p className="mt-2 text-xs text-digital">
          {entry.pending.limit === null
            ? t("rg.pendingRemoval", { when: fmtDate(entry.pending.effectiveAt) })
            : t("rg.pending", { limit: money(entry.pending.limit, cur), when: fmtDate(entry.pending.effectiveAt) })}
        </p>
      )}
      <form className="mt-3 flex flex-wrap items-end gap-2" onSubmit={(e) => {
        e.preventDefault();
        if (!parsed) return setError(t("rg.invalid.empty"));
        if (!parsed.ok) return setError(t(`rg.invalid.${parsed.reason}` as MessageKey));
        submit(parsed.minor);
      }}>
        <div className="flex min-w-40 flex-1 flex-col gap-1">
          <label htmlFor={id} className="text-xs text-platinum/60">{t("rg.amountLabel", { period: periodLabel, currency: cur })}</label>
          <input id={id} inputMode="decimal" autoComplete="off" value={draft} onChange={(e) => { setDraft(e.target.value); setError(null); }}
            aria-invalid={!!parsed && !parsed.ok}
            className="h-10 rounded-lg border border-white/12 bg-obsidian/60 px-3 font-mono text-sm tabular-nums outline-none focus:border-champagne/60" />
        </div>
        <Button type="submit" variant="primary" disabled={setLimit.isPending}>
          {current === null ? t("rg.setLimit") : t("rg.updateLimit")}
        </Button>
        {current !== null && (
          <Button variant="ghost" disabled={setLimit.isPending} onClick={() => submit(null)}>{t("rg.removeLimit")}</Button>
        )}
      </form>
      {timing !== "none" && (
        <p className={cx("mt-2 text-xs", timing === "immediate" ? "text-[#7fd9b9]" : "text-champagne")}>
          {timing === "immediate" ? t("rg.willApplyNow") : t("rg.willBeDelayed")}
        </p>
      )}
      {error && <p role="alert" className="mt-2 text-xs text-danger">{error}</p>}
    </li>
  );
}

function BreakSection() {
  const [choice, setChoice] = useState<ExclusionDuration | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [understood, setUnderstood] = useState(false);
  const exclude = useSelfExclude();
  const durationLabel = choice ? t(`rg.duration.${choice}` as MessageKey) : "";

  return (
    <section aria-labelledby="rg-break" className="flex flex-col gap-3">
      <SectionTitle><span id="rg-break">{t("rg.break")}</span></SectionTitle>
      <p className="text-sm text-platinum/70">{t("rg.breakIntro")}</p>
      {!confirming ? (
        <>
          <div role="radiogroup" aria-label={t("rg.choose")} className="grid grid-cols-3 gap-2">
            {EXCLUSION_DURATIONS.map((d) => (
              <button key={d} type="button" role="radio" aria-checked={choice === d} onClick={() => setChoice(d)}
                className={cx("rounded-lg border px-3 py-2 text-sm transition-colors",
                  choice === d ? "border-champagne bg-champagne/15 text-champagne" : "border-white/10 hover:border-white/25")}>
                {t(`rg.duration.${d}` as MessageKey)}
              </button>
            ))}
          </div>
          <Button variant="secondary" disabled={!choice} onClick={() => { setConfirming(true); setUnderstood(false); }}>{t("rg.continue")}</Button>
        </>
      ) : (
        <div className="rounded-xl border border-champagne/40 bg-black/30 p-4">
          <h3 className="font-display font-medium">{t("rg.confirmTitle")}</h3>
          <p className="mt-2 text-sm text-platinum/80">
            {choice === "permanent" ? t("rg.confirmPermanent") : t("rg.confirmBody", { duration: durationLabel })}
          </p>
          <label className="mt-3 flex items-start gap-2 text-sm">
            <input type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} className="mt-1 accent-[#c9a96e]" />
            {t("rg.confirmCheck")}
          </label>
          <div className="mt-4 flex gap-2">
            <Button variant="ghost" onClick={() => setConfirming(false)}>{t("common.back")}</Button>
            <Button variant="primary" disabled={!understood || exclude.isPending}
              onClick={() => choice && exclude.mutate(choice, { onSuccess: () => setConfirming(false) })}>
              {t("rg.confirm")}
            </Button>
          </div>
          {exclude.isError && <p role="alert" className="mt-2 text-xs text-danger">{t("rg.excludeFailed")}</p>}
        </div>
      )}
    </section>
  );
}

/** Stake limits, breaks/self-exclusion and support links. Neutral tone, no friction asymmetry. */
export function ResponsibleGamingPanel() {
  const token = useSession((s) => s.token);
  const player = useSession((s) => s.player);
  const status = useResponsibleGaming();
  const orgs = supportOrganizations();

  return (
    <div className="flex flex-col gap-6 text-sm">
      <p className="text-platinum/75">{t("rg.intro")}</p>
      {!token ? (
        <p className="text-platinum/60">{t("rg.signIn")}</p>
      ) : status.isLoading ? (
        <Spinner />
      ) : status.isError ? (
        <div className="flex items-center gap-3">
          <p className="text-danger">{status.error instanceof ApiError && status.error.unreachable ? t("api.unreachable") : t("api.error")}</p>
          <Button size="sm" onClick={() => status.refetch()}>{t("common.retry")}</Button>
        </div>
      ) : status.data ? (
        <>
          {isExclusionActive(status.data.exclusion) && status.data.exclusion && <ExclusionNotice exclusion={status.data.exclusion} />}
          <section aria-labelledby="rg-limits" className="flex flex-col gap-3">
            <SectionTitle><span id="rg-limits">{t("rg.limits")}</span></SectionTitle>
            <p className="text-xs text-platinum/70">{t("rg.limitsHint")}</p>
            <div className="rounded-lg border border-white/8 bg-white/[0.02] p-3 text-xs text-platinum/70">
              <strong className="font-medium text-platinum/90">{t("rg.ruleTitle")}. </strong>{t("rg.rule")}
            </div>
            <ul className="flex flex-col gap-3">
              {LIMIT_PERIODS.map((period) => (
                <LimitRow key={period} period={period} currency={player?.currency ?? "USD"}
                  entry={status.data!.limits.find((l) => l.period === period)} />
              ))}
            </ul>
          </section>
          {!isExclusionActive(status.data.exclusion) && <BreakSection />}
        </>
      ) : null}
      <section aria-labelledby="rg-support" className="flex flex-col gap-2">
        <SectionTitle><span id="rg-support">{t("rg.support")}</span></SectionTitle>
        {orgs.length === 0 ? (
          <p className="text-platinum/60">{t("rg.supportEmpty")}</p>
        ) : (
          <ul className="flex flex-col gap-1">
            {orgs.map((o) => (
              <li key={o.url}>
                <a href={o.url} target="_blank" rel="noopener noreferrer" className="text-champagne underline-offset-2 hover:underline">{o.name}</a>
                {o.region && <Badge className="ml-2">{o.region}</Badge>}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
