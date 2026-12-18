"use client";
import { formatMinor, isKnownCurrency } from "@pokertop/shared";
import { Button, Spinner } from "@/components/ui/primitives";
import { t } from "@/i18n";
import { ApiError } from "@/lib/api/client";
import { useTransactions, useWallet } from "@/lib/api/hooks";
import { useSession } from "@/lib/stores/session";

const fmt = (amount: number, currency: string) => (isKnownCurrency(currency) ? formatMinor(amount, currency) : `${amount} ${currency}`);

/** Compact balance chip for headers. */
export function WalletChip() {
  const token = useSession((s) => s.token);
  const wallet = useWallet();
  if (!token) return null;
  const first = wallet.data?.wallets[0];
  return (
    <span className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-black/30 px-3 py-1 text-xs" aria-label={t("wallet.title")}>
      <span className="text-platinum/55">{t("wallet.title")}</span>
      <span className="font-mono tabular-nums text-champagne">
        {wallet.isLoading ? "…" : first ? fmt(first.balance, first.currency) : "—"}
      </span>
    </span>
  );
}

export function WalletPanel({ showTransactions = true }: { showTransactions?: boolean }) {
  const token = useSession((s) => s.token);
  const wallet = useWallet();
  const tx = useTransactions(showTransactions);
  if (!token) return <p className="text-sm text-platinum/60">{t("wallet.signIn")}</p>;
  if (wallet.isLoading) return <Spinner />;
  if (wallet.isError)
    return (
      <div className="flex items-center gap-3 text-sm">
        <span className="text-danger">{wallet.error instanceof ApiError && wallet.error.unreachable ? t("api.unreachable") : t("api.error")}</span>
        <Button size="sm" onClick={() => wallet.refetch()}>{t("common.retry")}</Button>
      </div>
    );
  const wallets = wallet.data?.wallets ?? [];
  return (
    <div className="flex flex-col gap-4 text-sm">
      {wallets.length === 0 ? (
        <p className="text-platinum/60">{t("wallet.empty")}</p>
      ) : (
        <ul className="grid gap-2 sm:grid-cols-2">
          {wallets.map((w) => (
            <li key={w.currency} className="rounded-xl border border-white/8 bg-black/25 p-3">
              <div className="text-xs text-platinum/55">{w.currency}</div>
              <div className="font-mono text-xl tabular-nums text-champagne">{fmt(w.balance, w.currency)}</div>
            </li>
          ))}
        </ul>
      )}
      {showTransactions && (
        <div>
          <h3 className="mb-2 text-xs uppercase tracking-[0.18em] text-platinum/55">{t("wallet.transactions")}</h3>
          {tx.isLoading ? <Spinner /> : (tx.data?.items.length ?? 0) === 0 ? (
            <p className="text-platinum/55">{t("wallet.noTransactions")}</p>
          ) : (
            <ul className="divide-y divide-white/5">
              {tx.data!.items.slice(0, 8).map((i) => (
                <li key={i.id} className="flex items-center justify-between py-2">
                  <span className="capitalize text-platinum/80">{i.type.replace(/[_-]/g, " ")}</span>
                  <span className="flex flex-col items-end">
                    <span className={`font-mono tabular-nums ${i.amount < 0 ? "text-platinum/80" : "text-[#7fd9b9]"}`}>{fmt(i.amount, i.currency)}</span>
                    <time className="text-[11px] text-platinum/45" dateTime={i.createdAt}>{new Date(i.createdAt).toLocaleString("en-US")}</time>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      <p className="text-xs text-platinum/45">{t("wallet.note")}</p>
    </div>
  );
}
