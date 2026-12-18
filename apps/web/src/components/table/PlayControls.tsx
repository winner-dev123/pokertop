"use client";
import type { PlayTableActionRequest, PlayTableResponse, PokerSeatView } from "@pokertop/shared";
import { useEffect, useMemo, useState } from "react";
import { Button, Modal, Panel, cx } from "@/components/ui/primitives";
import { t } from "@/i18n";
import { type Card, cardLabel, isRed } from "@/lib/cards/deck";
import { formatChips, toCard } from "@/lib/play/cards";

const SUIT_GLYPH = { s: "♠", h: "♥", d: "♦", c: "♣" } as const;

export function HoleCard({ card, small }: { card: Card | null; small?: boolean }) {
  const size = small ? "h-12 w-9 text-xs sm:h-14 sm:w-10 sm:text-sm" : "h-16 w-11 text-sm sm:h-20 sm:w-14 sm:text-base";
  if (!card) {
    return <div aria-hidden className={cx("rounded-md border border-dashed border-white/15 bg-white/[0.02]", size)} />;
  }
  return (
    <div role="img" aria-label={cardLabel(card)}
      className={cx("relative flex flex-col items-start rounded-md bg-[#f6f3ec] p-1 font-serif font-semibold shadow-lg", size,
        isRed(card.suit) ? "text-[#a3242a]" : "text-[#12161d]")}>
      <span className="leading-none">{card.rank}</span>
      <span className="leading-none">{SUIT_GLYPH[card.suit]}</span>
      <span className={cx("absolute bottom-1 right-1 leading-none", small ? "text-base sm:text-lg" : "text-xl sm:text-2xl")}>{SUIT_GLYPH[card.suit]}</span>
    </div>
  );
}

function useNow(ms = 250) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(id);
  }, [ms]);
  return now;
}

function ActionTimer({ deadline, total }: { deadline: number | null; total: number }) {
  const now = useNow();
  if (deadline === null) {
    return <div className="flex h-12 w-12 items-center justify-center rounded-full border-2 border-white/10 font-mono text-xs text-platinum/40" role="timer" aria-label={t("table.timer")}>—</div>;
  }
  const left = Math.max(0, deadline - now);
  const k = Math.min(1, left / total);
  return (
    <div role="timer" aria-label={t("table.timer")} aria-live="off"
      className="relative flex h-12 w-12 items-center justify-center rounded-full font-mono text-sm"
      style={{ background: `conic-gradient(${k < 0.25 ? "#f87171" : "#c9a96e"} ${k * 360}deg, rgba(255,255,255,0.08) 0deg)` }}>
      <span className="flex h-10 w-10 items-center justify-center rounded-full bg-obsidian">{Math.ceil(left / 1000)}</span>
    </div>
  );
}

/** Pick a chip amount between `min` and `max`. */
function AmountPicker({ min, max, value, onChange, step, label }: {
  min: number; max: number; value: number; onChange: (v: number) => void; step: number; label: string;
}) {
  return (
    <div className="flex items-center gap-2">
      <label htmlFor="play-amount" className="text-[11px] text-platinum/60">{label}</label>
      <input id="play-amount" type="range" min={min} max={max} step={step} value={value}
        onChange={(e) => onChange(Number(e.target.value))} className="min-w-28 flex-1 accent-[#c9a96e]" />
      <input type="number" min={min} max={max} step={step} value={value} aria-label={label}
        onChange={(e) => onChange(Math.max(min, Math.min(max, Math.round(Number(e.target.value) || min))))}
        className="h-8 w-24 rounded-md border border-white/10 bg-black/30 px-2 text-right font-mono text-xs" />
    </div>
  );
}

export function BuyInModal({ open, onClose, title, min, max, balance, confirmLabel, onConfirm, pending, error }: {
  open: boolean;
  onClose: () => void;
  title: string;
  min: number;
  max: number;
  balance: number;
  confirmLabel: string;
  onConfirm: (amount: number) => void;
  pending: boolean;
  error: string | null;
}) {
  const cap = Math.min(max, balance);
  const [amount, setAmount] = useState(cap);
  useEffect(() => { if (open) setAmount(Math.max(min, Math.min(cap, Math.round(max / 2)))); }, [open, min, cap, max]);
  const affordable = cap >= min;
  return (
    <Modal open={open} onClose={onClose} title={title}>
      <div className="flex flex-col gap-4">
        <p className="text-sm text-platinum/70">{t("play.buyInHint", { min: formatChips(min), max: formatChips(max) })}</p>
        <p className="text-sm">{t("play.balance")}: <span className="font-mono text-champagne">{formatChips(balance)}</span></p>
        {affordable ? (
          <AmountPicker min={min} max={cap} value={amount} onChange={setAmount} step={Math.max(1, Math.round(min / 20))} label={t("play.amount")} />
        ) : (
          <p role="alert" className="text-sm text-champagne">{t("play.notEnough")}</p>
        )}
        {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>{t("common.cancel")}</Button>
          <Button variant="primary" disabled={!affordable || pending} onClick={() => onConfirm(amount)}>{confirmLabel}</Button>
        </div>
        <p className="text-[11px] text-platinum/45">{t("play.noCashValue")}</p>
      </div>
    </Modal>
  );
}

/** Text of the last finished hand's result, e.g. "Aria wins 1,200 with Two Pair". */
export function handResult(data: PlayTableResponse): string | null {
  const v = data.view;
  if (v.handInProgress || v.handNumber === 0) return null;
  const awards = v.events.filter((e) => e.type === "pot-award");
  if (awards.length === 0) return null;
  const parts = awards.map((a) => {
    if (a.type !== "pot-award") return "";
    const names = a.seats.map((s) => v.seats[s]?.name ?? t("table.seatN", { n: s + 1 })).join(" & ");
    return a.handDescription
      ? t("play.winsWith", { name: names, amount: formatChips(a.amount), hand: a.handDescription })
      : t("play.wins", { name: names, amount: formatChips(a.amount) });
  });
  return parts.join(" · ");
}

export interface PlayControlsProps {
  data: PlayTableResponse;
  /** Server clock minus local clock (ms). */
  clockOffset: number;
  myName: string;
  pending: boolean;
  error: string | null;
  onAct: (a: PlayTableActionRequest) => void;
  onRequestSit: () => void;
  onStandUp: () => void;
  onSitOut: (sittingOut: boolean) => void;
  onTopUp: () => void;
}

/** Community cards and pot, readable from any camera angle. */
function BoardStrip({ data }: { data: PlayTableResponse }) {
  const v = data.view;
  if (v.board.length === 0 && v.potTotal === 0) return null;
  return (
    <div className="flex items-center gap-3 rounded-xl border border-white/10 bg-obsidian/75 px-3 py-2 backdrop-blur" role="group" aria-label={t("table.community")}>
      <div className="flex gap-1.5">
        {Array.from({ length: 5 }, (_, i) => <HoleCard key={i} small card={v.board[i] ? toCard(v.board[i]!) : null} />)}
      </div>
      <div className={cx("flex flex-col text-xs", v.potTotal === 0 && "invisible")}>
        <span className="text-platinum/60">{t("table.pot")}</span>
        <span className="font-mono text-sm text-champagne">{formatChips(v.potTotal)}</span>
      </div>
    </div>
  );
}

/** Bottom action bar for a play-chip table. */
export function PlayControls(p: PlayControlsProps) {
  return (
    <>
      <BoardStrip data={p.data} />
      <PlayBar {...p} />
    </>
  );
}

function PlayBar(p: PlayControlsProps) {
  const v = p.data.view;
  const me: PokerSeatView | null = v.viewerSeat !== null ? v.seats[v.viewerSeat] ?? null : null;
  const legal = v.legalActions;
  const bb = v.config.bigBlind;

  const presets = useMemo(() => {
    if (!legal || (!legal.canBet && !legal.canRaise)) return [];
    const potAfterCall = v.potTotal + legal.callAmount;
    const clamp = (x: number) => Math.max(legal.minTo, Math.min(legal.maxTo, Math.round(x)));
    return [
      { label: t("play.min"), to: legal.minTo },
      { label: t("play.halfPot"), to: clamp(legal.callTo + potAfterCall / 2) },
      { label: t("play.pot"), to: clamp(legal.callTo + potAfterCall) },
      { label: t("table.allIn"), to: legal.maxTo },
    ];
  }, [legal, v.potTotal]);

  const [to, setTo] = useState(0);
  const turnKey = legal ? `${v.handNumber}:${v.events.length}` : "";
  useEffect(() => {
    if (legal) setTo(legal.minTo || legal.maxTo);
  }, [turnKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // Keyboard: F fold, C check/call, R bet/raise (ignored while typing).
  useEffect(() => {
    if (!legal) return;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable) || p.pending) return;
      const k = e.key.toLowerCase();
      if (k === "f" && legal.canFold && !legal.canCheck) p.onAct({ kind: "fold" });
      else if (k === "c") p.onAct(legal.canCheck ? { kind: "check" } : { kind: "call" });
      else if (k === "r" && (legal.canBet || legal.canRaise) && to > 0) raise();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const raise = () => {
    if (!legal) return;
    if (to >= legal.maxTo && legal.canAllIn) p.onAct({ kind: "all-in" });
    else p.onAct({ kind: legal.canBet ? "bet" : "raise", to });
  };

  if (!me) {
    const free = v.seats.some((s) => s === null);
    return (
      <Panel className="flex w-full max-w-3xl flex-wrap items-center justify-center gap-3 px-4 py-3 sm:gap-5">
        <div className="flex flex-col text-sm">
          <span className="text-platinum/80">{t("play.watching")}</span>
          <span className="text-[11px] text-platinum/50">
            {t("play.balance")}: <span className="font-mono text-champagne">{p.data.playChips === null ? "—" : formatChips(p.data.playChips)}</span>
          </span>
        </div>
        <Button variant="primary" disabled={!free || p.pending || p.data.playChips === null} onClick={p.onRequestSit}>
          {free ? t("play.sitDown") : t("play.tableFull")}
        </Button>
        {p.error && <p role="alert" className="w-full text-center text-xs text-red-300">{p.error}</p>}
      </Panel>
    );
  }

  const myCards = me.inHand ? me.holeCards?.map(toCard) ?? null : null;
  const toAct = v.toAct !== null ? v.seats[v.toAct] : null;
  const deadline = legal && v.actionDeadline !== null ? v.actionDeadline - p.clockOffset : null;
  const between = !v.handInProgress;
  const status = legal ? t("play.yourTurn")
    : me.sittingOut ? t("play.sittingOutHint")
    : me.leaving ? t("play.leaving")
    : between ? (me.stack === 0 ? t("play.busted") : t("play.nextHand"))
    : me.folded ? t("play.folded")
    : me.allIn ? t("table.allIn")
    : !me.inHand ? t("play.nextHand")
    : toAct ? t("play.waitingFor", { name: toAct.name })
    : "";

  return (
    <Panel className="flex w-full max-w-5xl flex-wrap items-center justify-center gap-3 px-3 py-3 sm:gap-5 sm:px-5">
      <div className="flex items-center gap-2" aria-label={t("table.yourCards")} role="group">
        <HoleCard card={myCards?.[0] ?? null} />
        <HoleCard card={myCards?.[1] ?? null} />
      </div>
      <div className="flex min-w-[16rem] flex-col gap-2">
        <div className="flex items-baseline justify-between gap-3 text-xs">
          <span className={cx(legal ? "font-medium text-champagne" : "text-platinum/70")} role="status" aria-live="polite">{status}</span>
          <span className="text-platinum/60">{t("play.stack")}: <span className="font-mono text-platinum">{formatChips(me.stack)}</span></span>
        </div>
        {legal ? (
          <>
            <div className="flex flex-wrap gap-2">
              {legal.canFold && !legal.canCheck && (
                <Button variant="secondary" className="min-w-20" disabled={p.pending} onClick={() => p.onAct({ kind: "fold" })}>{t("table.fold")}</Button>
              )}
              {legal.canCheck ? (
                <Button variant="secondary" className="min-w-20" disabled={p.pending} onClick={() => p.onAct({ kind: "check" })}>{t("table.check")}</Button>
              ) : legal.canCall ? (
                <Button variant="secondary" className="min-w-24" disabled={p.pending} onClick={() => p.onAct({ kind: "call" })}>
                  {t("play.callN", { amount: formatChips(legal.callAmount) })}{legal.callAmount >= me.stack ? ` (${t("table.allIn")})` : ""}
                </Button>
              ) : null}
              {(legal.canBet || legal.canRaise) ? (
                <Button variant="primary" className="min-w-28" disabled={p.pending || to <= 0} onClick={raise}>
                  {to >= legal.maxTo ? t("play.allInN", { amount: formatChips(legal.maxTo) })
                    : legal.canBet ? t("play.betN", { amount: formatChips(to) }) : t("play.raiseToN", { amount: formatChips(to) })}
                </Button>
              ) : legal.canAllIn && !legal.canCall ? (
                <Button variant="primary" disabled={p.pending} onClick={() => p.onAct({ kind: "all-in" })}>{t("play.allInN", { amount: formatChips(me.stack) })}</Button>
              ) : null}
            </div>
            {(legal.canBet || legal.canRaise) && legal.maxTo > legal.minTo && (
              <>
                <AmountPicker min={legal.minTo} max={legal.maxTo} value={Math.max(legal.minTo, Math.min(legal.maxTo, to))}
                  onChange={setTo} step={Math.max(1, Math.round(bb / 2))} label={legal.canBet ? t("table.betAmount") : t("play.raiseTo")} />
                <div className="flex gap-1.5">
                  {presets.map((x) => (
                    <button key={x.label} type="button" onClick={() => setTo(x.to)}
                      className={cx("rounded-md border px-2 py-0.5 text-[11px]", to === x.to ? "border-champagne text-champagne" : "border-white/10 text-platinum/70 hover:border-white/30")}>
                      {x.label}
                    </button>
                  ))}
                </div>
              </>
            )}
            <p className="hidden text-[10px] text-platinum/40 sm:block">{t("play.keys")}</p>
          </>
        ) : (
          <div className="flex flex-wrap gap-2">
            {me.sittingOut ? (
              <Button size="sm" variant="primary" disabled={p.pending} onClick={() => p.onSitOut(false)}>{t("play.imBack")}</Button>
            ) : (
              <Button size="sm" variant="secondary" disabled={p.pending || me.leaving} onClick={() => p.onSitOut(true)}>{t("play.sitOut")}</Button>
            )}
            <Button size="sm" variant="secondary" disabled={p.pending || me.leaving || (me.inHand && v.handInProgress) || me.stack >= v.config.maxBuyIn}
              onClick={p.onTopUp}>{t("play.topUp")}</Button>
            <Button size="sm" variant="ghost" disabled={p.pending || me.leaving} onClick={p.onStandUp}>{t("play.standUp")}</Button>
          </div>
        )}
        {p.error && <p role="alert" className="text-xs text-red-300">{p.error}</p>}
      </div>
      <ActionTimer deadline={deadline} total={v.config.actionTimeoutMs} />
    </Panel>
  );
}
