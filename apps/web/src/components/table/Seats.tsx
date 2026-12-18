"use client";
import type { AvatarConfig } from "@pokertop/shared";
import { useMemo } from "react";
import { SceneLabel } from "@/components/three/SceneLabel";
import { Avatar } from "@/components/avatar/Avatar";
import { Dot } from "@/components/ui/primitives";
import { t } from "@/i18n";
import type { AvatarDriver } from "@/lib/avatar/driver";
import type { SeatPose } from "@/lib/table/seats";
import { Chair } from "./TableObjects";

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
}

function NamePlate({ o, focused }: { o: SeatOccupant; focused: boolean }) {
  return (
    <SceneLabel position={[0, 1.62, 0]} distanceFactor={5.5} zIndexRange={[30, 0]}>
      <div className={`glass min-w-32 rounded-xl px-3 py-2 text-center ${focused ? "ring-1 ring-champagne" : ""}`}>
        <div className="flex items-center justify-center gap-1.5 text-[13px] font-medium text-platinum">
          <Dot tone={o.connected ? "on" : "off"} />
          <span className="max-w-28 truncate">{o.nick}</span>
          {o.isMe && <span className="text-[10px] text-champagne">({t("table.you")})</span>}
        </div>
        <div className="mt-0.5 flex items-center justify-center gap-2 text-[11px] text-platinum/55">
          <span className="font-mono" title={t("table.actionsDisabled")}>{t("table.chipsUnknown")}</span>
          <span aria-hidden>·</span>
          <span>{t("table.noAction")}</span>
        </div>
        <div className={`mt-1 text-[10px] ${o.sharing ? "text-digital" : "text-platinum/40"}`}>
          {o.sharing ? t("table.sharingOn") : t("table.sharingOff")}
        </div>
      </div>
    </SceneLabel>
  );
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

export function Seats({ seats, occupants, accent, detail, hideOwnHead, focusSeat, onFocus }: {
  seats: readonly SeatPose[];
  occupants: SeatOccupant[];
  accent: string;
  detail: "low" | "high";
  hideOwnHead: boolean;
  focusSeat: number | null;
  onFocus: (seat: number) => void;
}) {
  const bySeat = useMemo(() => new Map(occupants.map((o) => [o.seat, o])), [occupants]);
  const occupiedPoses = useMemo(() => occupants.map((o) => seats[o.seat]!).filter(Boolean), [occupants, seats]);
  return (
    <group>
      {seats.map((s) => {
        const o = bySeat.get(s.index);
        return (
          <group key={s.index} position={[s.x, 0, s.z]} rotation={[0, s.yaw, 0]}>
            <Chair accent={accent} />
            {o ? (
              <>
                <Avatar config={o.config} driver={o.driver} seed={o.playerId} pose="seated" detail={detail}
                  glanceYaws={glanceYaws(s, occupiedPoses.filter((p) => p.index !== s.index))}
                  hideHead={o.isMe && hideOwnHead} onSelect={o.isMe ? undefined : () => onFocus(s.index)} />
                {!(o.isMe && hideOwnHead) && <NamePlate o={o} focused={focusSeat === s.index} />}
              </>
            ) : (
              <SceneLabel position={[0, 1.05, 0]} distanceFactor={6} zIndexRange={[20, 0]}>
                <span className="whitespace-nowrap rounded-full border border-white/10 bg-obsidian/60 px-2.5 py-0.5 text-[11px] text-platinum/45">
                  {t("table.openSeat")}
                </span>
              </SceneLabel>
            )}
          </group>
        );
      })}
    </group>
  );
}
