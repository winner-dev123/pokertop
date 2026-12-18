"use client";
import type { AvatarConfig, PokerActionKind } from "@pokertop/shared";
import { useFrame } from "@react-three/fiber";
import { useEffect, useMemo, useRef, useState } from "react";
import type * as THREE from "three";
import { SceneLabel } from "@/components/three/SceneLabel";
import { Avatar } from "@/components/avatar/Avatar";
import { Dot, cx } from "@/components/ui/primitives";
import { type MessageKey, t } from "@/i18n";
import type { AvatarDriver } from "@/lib/avatar/driver";
import type { PostureCues, SeatMotion } from "@/lib/avatar/posture";
import { formatChips } from "@/lib/play/cards";
import type { SeatPose } from "@/lib/table/seats";
import { Chair } from "./TableObjects";

/** Live poker state shown on a seat's nameplate. */
export interface SeatPlay {
  stack: number;
  lastAction: PokerActionKind | null;
  folded: boolean;
  allIn: boolean;
  sittingOut: boolean;
  isBot: boolean;
  /** This seat is on the clock. */
  toAct: boolean;
  /** Local epoch ms when the clock runs out (already corrected for server clock skew). */
  deadline: number | null;
  /** Just won chips (shown briefly after a hand). */
  won: number;
}

export interface SeatOccupant {
  seat: number;
  slot: number;
  playerId: string;
  nick: string;
  sharing: boolean;
  isMe: boolean;
  config: AvatarConfig;
  driver: AvatarDriver;
  connected: boolean;
  play?: SeatPlay;
}

const ACTION_LABEL: Record<PokerActionKind, MessageKey> = {
  fold: "table.fold", check: "table.check", call: "table.call", bet: "table.bet", raise: "table.raise", "all-in": "table.allIn",
};

function TurnClock({ deadline, total }: { deadline: number; total: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 200);
    return () => clearInterval(id);
  }, []);
  const left = Math.max(0, deadline - now);
  const k = Math.min(1, left / total);
  return (
    <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-white/10" role="timer" aria-label={t("table.timer")}>
      <div className={cx("h-full rounded-full transition-[width] duration-200", k < 0.25 ? "bg-red-400" : "bg-champagne")} style={{ width: `${k * 100}%` }} />
    </div>
  );
}

function NamePlate({ o, focused, actionTimeoutMs }: { o: SeatOccupant; focused: boolean; actionTimeoutMs: number }) {
  const p = o.play;
  const status = !p ? t("table.noAction")
    : p.won > 0 ? t("table.won", { amount: formatChips(p.won) })
    : p.sittingOut ? t("table.sittingOut")
    : p.allIn ? t("table.allIn")
    : p.toAct ? t("table.thinking")
    : p.lastAction ? t(ACTION_LABEL[p.lastAction])
    : t("table.noAction");
  return (
    <SceneLabel position={[0, 1.62, 0]} distanceFactor={5.5} zIndexRange={[30, 0]}>
      <div className={cx(
        "glass min-w-32 rounded-xl px-3 py-2 text-center transition-opacity",
        focused && "ring-1 ring-champagne",
        p?.toAct && "ring-2 ring-champagne/80",
        p?.won ? "ring-2 ring-emerald-400/80" : "",
        (p?.folded || p?.sittingOut) && "opacity-60",
      )}>
        <div className="flex items-center justify-center gap-1.5 text-[13px] font-medium text-platinum">
          <Dot tone={o.connected ? "on" : "off"} />
          <span className="max-w-28 truncate">{o.nick}</span>
          {o.isMe && <span className="text-[10px] text-champagne">({t("table.you")})</span>}
          {p?.isBot && <span className="rounded bg-white/10 px-1 text-[9px] uppercase tracking-wide text-platinum/60">{t("table.bot")}</span>}
        </div>
        <div className="mt-0.5 flex items-center justify-center gap-2 text-[11px] text-platinum/60">
          <span className="font-mono text-platinum/85">{p ? formatChips(p.stack) : t("table.chipsUnknown")}</span>
          <span aria-hidden>·</span>
          <span className={cx(p?.won ? "text-emerald-300" : p?.toAct ? "text-champagne" : "")}>{status}</span>
        </div>
        {p?.toAct && p.deadline !== null && !p.isBot && <TurnClock deadline={p.deadline} total={actionTimeoutMs} />}
        {!p?.isBot && (
          <div className={`mt-1 text-[10px] ${o.sharing ? "text-digital" : "text-platinum/40"}`}>
            {o.sharing ? t("table.sharingOn") : t("table.sharingOff")}
          </div>
        )}
      </div>
    </SceneLabel>
  );
}

/** A chair that slides back while its player stands up. */
function MovingChair({ accent, motion }: { accent: string; motion: SeatMotion }) {
  const ref = useRef<THREE.Group>(null);
  useFrame(() => {
    if (ref.current) ref.current.position.z = -motion.chairBack;
  });
  return (
    <group ref={ref}>
      <Chair accent={accent} />
    </group>
  );
}

function postureCues(play: SeatPlay | undefined): PostureCues | null {
  return play ? { toAct: play.toAct, won: play.won, stack: play.stack, folded: play.folded, sittingOut: play.sittingOut } : null;
}

function glanceYaws(seat: SeatPose, others: SeatPose[]): number[] {
  const out: number[] = [];
  for (const o of others) {
    let a = Math.atan2(o.x - seat.x, o.z - seat.z) - seat.yaw;
    a = Math.atan2(Math.sin(a), Math.cos(a));
    if (Math.abs(a) < 1.1) out.push(a);
  }
  return out;
}

export function Seats({ seats, occupants, accent, detail, hideOwnHead, focusSeat, onFocus, onSit, actionTimeoutMs = 20_000 }: {
  seats: readonly SeatPose[];
  occupants: SeatOccupant[];
  accent: string;
  detail: "low" | "high";
  hideOwnHead: boolean;
  focusSeat: number | null;
  onFocus: (seat: number) => void;
  /** Set when the viewer may take an open seat. */
  onSit?: (seat: number) => void;
  actionTimeoutMs?: number;
}) {
  const bySeat = useMemo(() => new Map(occupants.map((o) => [o.seat, o])), [occupants]);
  const motions = useMemo(() => seats.map((): SeatMotion => ({ chairBack: 0 })), [seats]);
  const occupiedPoses = useMemo(() => occupants.map((o) => seats[o.seat]!).filter(Boolean), [occupants, seats]);
  return (
    <group>
      {seats.map((s) => {
        const o = bySeat.get(s.index);
        return (
          <group key={s.index} position={[s.x, 0, s.z]} rotation={[0, s.yaw, 0]}>
            <MovingChair accent={accent} motion={motions[s.index]!} />
            {o ? (
              <>
                {/* Keyed by player: a new occupant walks in and sits down. */}
                <Avatar key={o.playerId} config={o.config} driver={o.driver} seed={o.playerId} pose="seated" detail={detail} entrance
                  cues={postureCues(o.play)} seatMotion={motions[s.index]}
                  glanceYaws={glanceYaws(s, occupiedPoses.filter((p) => p.index !== s.index))}
                  hideHead={o.isMe && hideOwnHead} onSelect={o.isMe ? undefined : () => onFocus(s.index)} />
                {/* Your own stack and status live in the action bar; a plate here would cover the board. */}
                {!(o.isMe && (hideOwnHead || o.play)) && <NamePlate o={o} focused={focusSeat === s.index} actionTimeoutMs={actionTimeoutMs} />}
              </>
            ) : (
              <SceneLabel position={[0, 1.05, 0]} distanceFactor={6} zIndexRange={[20, 0]}>
                {onSit ? (
                  <button type="button" onClick={() => onSit(s.index)}
                    className="pointer-events-auto whitespace-nowrap rounded-full border border-champagne/60 bg-obsidian/80 px-3 py-1 text-[12px] font-medium text-champagne shadow-lg hover:bg-champagne hover:text-obsidian">
                    {t("table.sitHere")}
                  </button>
                ) : (
                  <span className="whitespace-nowrap rounded-full border border-white/10 bg-obsidian/60 px-2.5 py-0.5 text-[11px] text-platinum/45">
                    {t("table.openSeat")}
                  </span>
                )}
              </SceneLabel>
            )}
          </group>
        );
      })}
    </group>
  );
}
