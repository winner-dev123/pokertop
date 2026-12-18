"use client";
import { formatMinor, isKnownCurrency } from "@pokertop/shared";
import Link from "next/link";
import { useEffect, useId, useState } from "react";
import { AuthPrompt } from "@/components/auth/AuthPrompt";
import { apiErrorText } from "@/components/auth/AuthParts";
import { Brand } from "@/components/shell/Brand";
import { Badge, Button, Modal, Panel, SectionTitle, Segmented, Spinner, cx } from "@/components/ui/primitives";
import { type MessageKey, t } from "@/i18n";
import {
  type AuditEntry, type PlayerDetail, type PlayerStatus, type StaffMe, newIdempotencyKey, useAdjustBalance, useAdminPlayer,
  useAdminSearch, useAuditLog, useReconciliation, useSetPlayerStatus, useStaffMe,
} from "@/lib/api/admin";
import { ApiError } from "@/lib/api/client";
import { parseMajorToMinor } from "@/lib/money";
import { useSession } from "@/lib/stores/session";

type Tab = "players" | "audit" | "ledger";

const money = (minor: number, currency: string) => (isKnownCurrency(currency) ? formatMinor(minor, currency) : `${minor} ${currency}`);
const when = (iso: string) => new Date(iso).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });
const STATUS_TONE: Record<PlayerStatus, "emerald" | "danger" | "gold" | "neutral"> = {
  active: "emerald", suspended: "danger", self_excluded: "gold", closed: "neutral",
};

export function AdminView() {
  const hydrated = useSession((s) => s.hydrated);
  const token = useSession((s) => s.token);
  const staff = useStaffMe();
  const [tab, setTab] = useState<Tab>("players");

  let body;
  if (!hydrated) body = <Spinner />;
  else if (!token) body = <div className="max-w-md"><AuthPrompt /></div>;
  else if (staff.isPending) body = <Spinner label={t("common.loading")} />;
  else if (staff.isError) {
    const forbidden = staff.error instanceof ApiError && staff.error.status === 403;
    body = (
      <Panel className="max-w-md p-6">
        <h2 className="font-display text-lg font-medium">{forbidden ? t("admin.staffOnly") : t("api.error")}</h2>
        <p className="mt-2 text-sm text-platinum/70">{forbidden ? t("admin.staffOnlyHint") : apiErrorText(staff.error)}</p>
      </Panel>
    );
  } else {
    const me = staff.data;
    const can = (p: StaffMe["permissions"][number]) => me.permissions.includes(p);
    body = (
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center gap-3">
          <div className="w-full max-w-sm">
            <Segmented<Tab> label={t("admin.sections")} value={tab} onChange={setTab} options={[
              { value: "players", label: t("admin.tab.players") },
              { value: "audit", label: t("admin.tab.audit"), disabled: !can("audit:read") },
              { value: "ledger", label: t("admin.tab.ledger"), disabled: !can("ledger:read") },
            ]} />
          </div>
          <div className="flex gap-1">{me.roles.map((r) => <Badge key={r} tone="cyan">{t(`admin.role.${r}` as MessageKey)}</Badge>)}</div>
        </div>
        {tab === "players" && <PlayersTab me={me} />}
        {tab === "audit" && can("audit:read") && <GlobalAudit />}
        {tab === "ledger" && can("ledger:read") && <LedgerCheck />}
      </div>
    );
  }

  return (
    <main className="min-h-dvh bg-obsidian">
      <header className="flex flex-wrap items-center gap-3 border-b border-white/8 px-4 py-3 sm:px-8">
        <Brand />
        <h1 className="font-display text-lg font-medium text-platinum/90">{t("admin.title")}</h1>
        <Link href="/" className="ml-auto text-sm text-champagne underline-offset-2 hover:underline">{t("admin.backToLobby")}</Link>
      </header>
      <div className="px-4 py-5 sm:px-8">{body}</div>
    </main>
  );
}

// ---------------------------------------------------------------------------

function PlayersTab({ me }: { me: StaffMe }) {
  const [query, setQuery] = useState("");
  const [debounced, setDebounced] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const searchId = useId();
  useEffect(() => {
    const h = setTimeout(() => setDebounced(query.trim()), 300);
    return () => clearTimeout(h);
  }, [query]);
  const results = useAdminSearch(debounced, true);

  return (
    <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
      <Panel className="flex w-full shrink-0 flex-col gap-3 p-4 lg:w-80">
        <label htmlFor={searchId} className="text-xs text-platinum/70">{t("admin.search")}</label>
        <input id={searchId} type="search" value={query} onChange={(e) => setQuery(e.target.value)} autoComplete="off"
          className="h-10 rounded-xl border border-white/12 bg-obsidian/60 px-3 text-sm outline-none focus:border-champagne/60" />
        <p className="text-[11px] text-platinum/45">{t("admin.searchHint")}</p>
        {results.isError ? (
          <p role="alert" className="text-xs text-danger">{apiErrorText(results.error)}</p>
        ) : !results.data ? (
          <Spinner />
        ) : results.data.length === 0 ? (
          <p className="text-sm text-platinum/60">{t("admin.noResults")}</p>
        ) : (
          <ul className="flex flex-col gap-1" aria-label={t("admin.tab.players")}>
            {results.data.map((p) => (
              <li key={p.id}>
                <button type="button" onClick={() => setSelected(p.id)} aria-current={selected === p.id}
                  className={cx("w-full rounded-lg border px-3 py-2 text-left text-sm transition-colors",
                    selected === p.id ? "border-champagne/50 bg-champagne/10" : "border-transparent hover:bg-white/5")}>
                  <span className="flex items-center justify-between gap-2">
                    <span className="truncate font-medium">{p.nickname}</span>
                    <Badge tone={STATUS_TONE[p.status]}>{t(`admin.status.${p.status}` as MessageKey)}</Badge>
                  </span>
                  <span className="block truncate text-xs text-platinum/55">
                    {p.email ?? t("admin.guest")}{p.email && !p.emailVerified ? ` · ${t("admin.unverified")}` : ""}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Panel>
      <div className="min-w-0 flex-1">
        {selected ? <PlayerPanel id={selected} me={me} /> : (
          <Panel className="p-6 text-sm text-platinum/60">{t("admin.selectPlayer")}</Panel>
        )}
      </div>
    </div>
  );
}

function PlayerPanel({ id, me }: { id: string; me: StaffMe }) {
  const player = useAdminPlayer(id);
  if (player.isError) return <Panel className="p-6"><p role="alert" className="text-sm text-danger">{apiErrorText(player.error)}</p></Panel>;
  if (!player.data) return <Panel className="p-6"><Spinner /></Panel>;
  const p = player.data;
  const self = p.id === me.id;
  return (
    <div className="flex flex-col gap-4">
      <Panel className="p-5">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="font-display text-xl font-medium">{p.nickname}</h2>
          <Badge tone={STATUS_TONE[p.status]}>{t(`admin.status.${p.status}` as MessageKey)}</Badge>
          {p.staffRoles.length > 0 && <Badge tone="cyan">{t("admin.staffRoles", { roles: p.staffRoles.join(", ") })}</Badge>}
        </div>
        <dl className="mt-4 grid grid-cols-1 gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
          <Row label={t("admin.playerId")}><span className="font-mono text-xs">{p.id}</span></Row>
          <Row label={t("admin.joined")}>{when(p.createdAt)}</Row>
          {p.account ? (
            <>
              <Row label={t("admin.email")}>
                {p.account.email}{" "}
                {!p.account.emailVerifiedAt && <Badge tone="gold">{t("admin.emailUnverified")}</Badge>}
              </Row>
              <Row label={t("admin.dob")}>{p.account.dateOfBirth}</Row>
              <Row label={t("admin.country")}>{p.account.country}</Row>
              <Row label={t("admin.passwordChanged")}>{p.account.passwordChangedAt ? when(p.account.passwordChangedAt) : t("admin.never")}</Row>
            </>
          ) : (
            <p className="text-platinum/60 sm:col-span-2">{t("admin.guestAccount")}</p>
          )}
        </dl>
        <SectionTitle className="mt-5">{t("admin.wallets")}</SectionTitle>
        {p.wallets.length === 0 ? <p className="mt-2 text-sm text-platinum/60">{t("admin.noWallets")}</p> : (
          <ul className="mt-2 flex flex-wrap gap-2">
            {p.wallets.map((w) => (
              <li key={w.currency} className="rounded-lg border border-white/10 bg-black/25 px-3 py-1.5 font-mono text-sm tabular-nums text-champagne">
                {money(w.balance, w.currency)}
              </li>
            ))}
          </ul>
        )}
      </Panel>

      {(me.permissions.includes("players:status") || me.permissions.includes("players:close")) && (
        <StatusActions player={p} me={me} self={self} />
      )}
      {me.permissions.includes("wallet:adjust") && <Adjustment player={p} self={self} />}
      <ResponsibleGamingSummary player={p} />
      <Transactions player={p} />
      <Panel className="p-5">
        <SectionTitle>{t("admin.playerAudit")}</SectionTitle>
        <AuditList entries={p.audit} showTarget={false} />
      </Panel>
    </div>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col">
      <dt className="text-xs text-platinum/50">{label}</dt>
      <dd className="break-words">{children}</dd>
    </div>
  );
}

// ---------------------------------------------------------------------------

type StatusAction = "suspended" | "active" | "closed";

function StatusActions({ player, me, self }: { player: PlayerDetail; me: StaffMe; self: boolean }) {
  const [action, setAction] = useState<StatusAction | null>(null);
  const canStatus = me.permissions.includes("players:status");
  const canClose = me.permissions.includes("players:close");
  const note = self ? t("admin.ownAccountNote")
    : player.status === "self_excluded" ? t("admin.selfExcludedNote")
    : player.status === "closed" ? t("admin.closedNote") : null;
  const locked = note !== null;
  return (
    <Panel className="p-5">
      <SectionTitle>{t("admin.actions")}</SectionTitle>
      {note ? <p className="mt-2 text-sm text-platinum/60">{note}</p> : (
        <div className="mt-3 flex flex-wrap gap-2">
          {canStatus && player.status === "active" && <Button variant="secondary" onClick={() => setAction("suspended")}>{t("admin.suspend")}</Button>}
          {canStatus && player.status === "suspended" && <Button variant="secondary" onClick={() => setAction("active")}>{t("admin.reactivate")}</Button>}
          {canClose && <Button variant="danger" onClick={() => setAction("closed")}>{t("admin.close")}</Button>}
        </div>
      )}
      {!locked && action && <StatusDialog player={player} action={action} onClose={() => setAction(null)} />}
    </Panel>
  );
}

function StatusDialog({ player, action, onClose }: { player: PlayerDetail; action: StatusAction; onClose: () => void }) {
  const [reason, setReason] = useState("");
  const mutation = useSetPlayerStatus(player.id);
  const reasonId = useId();
  const label = { suspended: t("admin.suspend"), active: t("admin.reactivate"), closed: t("admin.close") }[action];
  const warning = { suspended: t("admin.suspendWarning"), active: t("admin.reactivateWarning"), closed: t("admin.closeWarning") }[action];
  const valid = reason.trim().length >= 5 && reason.trim().length <= 500;
  return (
    <Modal open onClose={onClose} title={t("admin.confirmStatus", { action: label, nickname: player.nickname })}>
      <form className="flex flex-col gap-3" onSubmit={(e) => {
        e.preventDefault();
        if (valid) mutation.mutate({ status: action, reason: reason.trim() }, { onSuccess: onClose });
      }}>
        <p className={cx("text-sm", action === "closed" ? "text-danger" : "text-platinum/75")}>{warning}</p>
        <label htmlFor={reasonId} className="text-xs text-platinum/70">{t("admin.reason")}</label>
        <textarea id={reasonId} value={reason} onChange={(e) => setReason(e.target.value)} rows={3} maxLength={500} required
          aria-describedby={`${reasonId}-hint`}
          className="rounded-xl border border-white/12 bg-obsidian/60 p-3 text-sm outline-none focus:border-champagne/60" />
        <p id={`${reasonId}-hint`} className="text-[11px] text-platinum/45">{t("admin.reasonHint")}</p>
        {mutation.isError && <p role="alert" className="text-sm text-danger">{apiErrorText(mutation.error)}</p>}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>{t("common.cancel")}</Button>
          <Button type="submit" variant={action === "closed" ? "danger" : "primary"} disabled={!valid || mutation.isPending}>
            {mutation.isPending ? t("common.saving") : t("admin.confirm")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------------------

function Adjustment({ player, self }: { player: PlayerDetail; self: boolean }) {
  const currencies = player.wallets.map((w) => w.currency);
  const [currency, setCurrency] = useState(currencies[0] ?? player.currency);
  const [direction, setDirection] = useState<"credit" | "debit">("credit");
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [reviewing, setReviewing] = useState(false);
  // One key per intended adjustment; kept across retries so a resubmit can never double-apply.
  const [key, setKey] = useState(newIdempotencyKey);
  const [result, setResult] = useState<string | null>(null);
  const mutation = useAdjustBalance(player.id);
  const amountId = useId();
  const reasonId = useId();

  const parsed = amount.trim() ? parseMajorToMinor(amount, currency) : null;
  const minor = parsed?.ok ? parsed.minor : 0;
  const signed = direction === "credit" ? minor : -minor;
  const current = player.wallets.find((w) => w.currency === currency)?.balance ?? 0;
  const after = current + signed;
  const reasonOk = reason.trim().length >= 5 && reason.trim().length <= 500;
  const amountError = parsed && !parsed.ok ? t(`rg.invalid.${parsed.reason}` as MessageKey)
    : parsed?.ok && minor === 0 ? t("rg.invalid.empty")
    : after < 0 ? t("admin.wouldGoNegative") : null;
  const ready = !!parsed?.ok && minor > 0 && after >= 0 && reasonOk;

  if (self) {
    return <Panel className="p-5"><SectionTitle>{t("admin.adjust")}</SectionTitle><p className="mt-2 text-sm text-platinum/60">{t("admin.ownAccountNote")}</p></Panel>;
  }
  if (currencies.length === 0) return null;
  const edit = () => { setReviewing(false); mutation.reset(); };

  return (
    <Panel className="p-5">
      <SectionTitle>{t("admin.adjust")}</SectionTitle>
      {result && <p role="status" className="mt-2 text-sm text-[#7fd9b9]">{result}</p>}
      {!reviewing ? (
        <form className="mt-3 flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); if (ready) { setResult(null); setReviewing(true); } }}>
          <div className="flex flex-wrap gap-3">
            <div className="w-48">
              <Segmented label={t("admin.direction")} value={direction} onChange={(v) => { setDirection(v); setKey(newIdempotencyKey()); }} options={[
                { value: "credit", label: t("admin.credit") }, { value: "debit", label: t("admin.debit") },
              ]} />
            </div>
            {currencies.length > 1 && (
              <div className="w-40">
                <Segmented label={t("admin.currency")} value={currency} onChange={(v) => { setCurrency(v); setKey(newIdempotencyKey()); }}
                  options={currencies.map((c) => ({ value: c, label: c }))} />
              </div>
            )}
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor={amountId} className="text-xs text-platinum/70">{t("admin.amount", { currency })}</label>
            <input id={amountId} inputMode="decimal" autoComplete="off" value={amount}
              onChange={(e) => { setAmount(e.target.value); setKey(newIdempotencyKey()); }} aria-invalid={!!amountError}
              className="h-10 max-w-48 rounded-lg border border-white/12 bg-obsidian/60 px-3 font-mono text-sm tabular-nums outline-none focus:border-champagne/60" />
            {amountError && <p className="text-[11px] text-danger">{amountError}</p>}
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor={reasonId} className="text-xs text-platinum/70">{t("admin.reason")}</label>
            <textarea id={reasonId} value={reason} onChange={(e) => setReason(e.target.value)} rows={2} maxLength={500}
              className="rounded-xl border border-white/12 bg-obsidian/60 p-3 text-sm outline-none focus:border-champagne/60" />
            <p className="text-[11px] text-platinum/45">{t("admin.reasonHint")}</p>
          </div>
          <div><Button type="submit" variant="primary" disabled={!ready}>{t("admin.review")}</Button></div>
        </form>
      ) : (
        <div className="mt-3 flex flex-col gap-3">
          <p className="text-sm">
            {t("admin.adjustSummary", {
              direction: direction === "credit" ? t("admin.credit") : t("admin.debit"),
              amount: money(minor, currency), nickname: player.nickname, before: money(current, currency), after: money(after, currency),
            })}
          </p>
          <p className="text-xs text-platinum/55">“{reason.trim()}”</p>
          {mutation.isError && <p role="alert" className="text-sm text-danger">{apiErrorText(mutation.error)}</p>}
          <div className="flex gap-2">
            <Button variant="ghost" onClick={edit} disabled={mutation.isPending}>{t("admin.edit")}</Button>
            <Button variant="primary" disabled={mutation.isPending} onClick={() => mutation.mutate(
              { amount: signed, currency, reason: reason.trim(), idempotencyKey: key },
              {
                onSuccess: (r) => {
                  setResult(t(r.duplicate ? "admin.adjustDuplicate" : "admin.adjustDone", { balance: money(r.balance, r.currency) }));
                  setReviewing(false);
                  setAmount("");
                  setReason("");
                  setKey(newIdempotencyKey());
                },
              },
            )}>
              {mutation.isPending ? t("common.saving") : t("admin.adjustApply")}
            </Button>
          </div>
        </div>
      )}
    </Panel>
  );
}

// ---------------------------------------------------------------------------

function ResponsibleGamingSummary({ player }: { player: PlayerDetail }) {
  const rg = player.responsibleGaming;
  const limits = rg.limits.filter((l) => l.limit !== null);
  return (
    <Panel className="p-5">
      <SectionTitle>{t("admin.rg")}</SectionTitle>
      {!rg.exclusion && limits.length === 0 ? <p className="mt-2 text-sm text-platinum/60">{t("admin.rgNone")}</p> : (
        <ul className="mt-2 flex flex-col gap-1 text-sm">
          {rg.exclusion && (
            <li className="text-champagne">
              {rg.exclusion.endsAt
                ? t("admin.rgExcluded", { until: when(rg.exclusion.endsAt) })
                : t("admin.rgExcludedForever")}
            </li>
          )}
          {limits.map((l) => (
            <li key={l.period}>
              {t(`rg.period.${l.period}` as MessageKey)}: {t("admin.rgLimit", { used: money(l.used, l.currency), limit: money(l.limit!, l.currency) })}
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

function Transactions({ player }: { player: PlayerDetail }) {
  return (
    <Panel className="p-5">
      <SectionTitle>{t("admin.transactions")}</SectionTitle>
      {player.transactions.length === 0 ? <p className="mt-2 text-sm text-platinum/60">{t("admin.noTransactions")}</p> : (
        <div className="mt-2 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="text-platinum/50">
              <tr>
                <th className="py-1 pr-3 font-normal">{t("admin.col.when")}</th>
                <th className="py-1 pr-3 font-normal">{t("admin.col.type")}</th>
                <th className="py-1 pr-3 text-right font-normal">{t("admin.col.amount")}</th>
                <th className="py-1 text-right font-normal">{t("admin.col.balanceAfter")}</th>
              </tr>
            </thead>
            <tbody className="font-mono tabular-nums">
              {player.transactions.map((tx) => (
                <tr key={tx.id} className="border-t border-white/5">
                  <td className="py-1 pr-3 font-sans text-platinum/70">{when(tx.createdAt)}</td>
                  <td className="py-1 pr-3">{tx.type}</td>
                  <td className={cx("py-1 pr-3 text-right", tx.amount < 0 ? "text-danger" : "text-[#7fd9b9]")}>{money(tx.amount, tx.currency)}</td>
                  <td className="py-1 text-right">{money(tx.balanceAfter, tx.currency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}

function AuditList({ entries, showTarget }: { entries: AuditEntry[]; showTarget: boolean }) {
  if (entries.length === 0) return <p className="mt-2 text-sm text-platinum/60">{t("admin.noAudit")}</p>;
  return (
    <ul className="mt-2 flex flex-col gap-2">
      {entries.map((e) => (
        <li key={e.id} className="rounded-lg border border-white/8 bg-black/25 p-3 text-sm">
          <div className="flex flex-wrap items-baseline gap-x-2 text-xs text-platinum/55">
            <time dateTime={e.at}>{when(e.at)}</time>
            <span>{t("admin.auditBy", { actor: e.actor })}</span>
            {showTarget && e.targetNickname && <span>→ {e.targetNickname}</span>}
          </div>
          <div className="mt-1 font-mono text-xs text-digital">{e.action}{auditDetail(e)}</div>
          <div className="mt-1 text-platinum/85">“{e.reason}”</div>
        </li>
      ))}
    </ul>
  );
}

function auditDetail(e: AuditEntry): string {
  const d = e.details;
  if (e.action === "wallet.adjust" && typeof d.amount === "number" && typeof d.currency === "string") {
    return ` ${d.amount > 0 ? "+" : ""}${money(d.amount, d.currency)}`;
  }
  if (typeof d.from === "string" && typeof d.to === "string") return ` ${d.from} → ${d.to}`;
  if (typeof d.role === "string") return ` ${d.role}`;
  return "";
}

function GlobalAudit() {
  const audit = useAuditLog(true);
  return (
    <Panel className="max-w-3xl p-5">
      <SectionTitle>{t("admin.tab.audit")}</SectionTitle>
      {audit.isError ? <p role="alert" className="mt-2 text-sm text-danger">{apiErrorText(audit.error)}</p>
        : !audit.data ? <Spinner /> : <AuditList entries={audit.data} showTarget />}
    </Panel>
  );
}

function LedgerCheck() {
  const rec = useReconciliation(true);
  return (
    <Panel className="max-w-3xl p-5">
      <div className="flex items-center justify-between gap-3">
        <SectionTitle>{t("admin.tab.ledger")}</SectionTitle>
        <Button size="sm" variant="ghost" disabled={rec.isFetching} onClick={() => void rec.refetch()}>{t("admin.rerun")}</Button>
      </div>
      {rec.isError ? <p role="alert" className="mt-2 text-sm text-danger">{apiErrorText(rec.error)}</p> : !rec.data ? <Spinner /> : (
        <div className="mt-2 flex flex-col gap-2 text-sm">
          <p className={rec.data.ok ? "text-[#7fd9b9]" : "text-danger"}>
            {rec.data.ok ? t("admin.ledgerOk") : t("admin.ledgerBad", { count: rec.data.mismatches.length })}
          </p>
          <p className="text-xs text-platinum/50">{t("admin.ledgerCheckedAt", { when: when(rec.data.at) })}</p>
          {rec.data.mismatches.length > 0 && (
            <table className="w-full text-left text-xs">
              <thead className="text-platinum/50">
                <tr><th className="py-1 font-normal">{t("admin.playerId")}</th><th className="py-1 text-right font-normal">{t("admin.col.balance")}</th><th className="py-1 text-right font-normal">{t("admin.col.ledgerSum")}</th></tr>
              </thead>
              <tbody className="font-mono tabular-nums">
                {rec.data.mismatches.map((m) => (
                  <tr key={`${m.playerId}-${m.currency}`} className="border-t border-white/5">
                    <td className="py-1">{m.playerId}</td>
                    <td className="py-1 text-right">{money(m.balance, m.currency)}</td>
                    <td className="py-1 text-right">{money(m.ledgerSum, m.currency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </Panel>
  );
}
