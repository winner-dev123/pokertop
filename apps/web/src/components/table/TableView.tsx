"use client";
import { ARENAS, type ArenaDefinition, DEFAULT_AVATAR, getArena } from "@pokertop/shared";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { AuthPrompt } from "@/components/auth/AuthPrompt";
import { Button, Panel, Spinner } from "@/components/ui/primitives";
import { t } from "@/i18n";
import { ApiError } from "@/lib/api/client";
import { useAvatarConfig, useRooms } from "@/lib/api/hooks";
import { standInAvatar } from "@/lib/avatar/presets";
import type { Card } from "@/lib/cards/deck";
import { localDriver } from "@/lib/face/localTracking";
import { remoteDriver } from "@/lib/realtime/hub";
import { REALTIME_ENABLED } from "@/lib/config";
import { useRoomMembership } from "@/lib/realtime/useRealtime";
import { useRoom } from "@/lib/stores/room";
import { useSession } from "@/lib/stores/session";
import { useSettings } from "@/lib/stores/settings";
import { useTracking } from "@/lib/stores/tracking";
import { CAMERA_MODES, type CameraMode } from "@/lib/table/camera";
import { type SeatCount, seatForSlot } from "@/lib/table/seats";
import { useReducedMotion } from "@/lib/useReducedMotion";
import type { SeatOccupant } from "./Seats";
import { IMPLEMENTED_ARENAS } from "./TableScene";
import { TableHud } from "./TableHud";

const TableScene = dynamic(() => import("./TableScene"), {
  ssr: false,
  loading: () => <div className="absolute inset-0 flex items-center justify-center"><Spinner /></div>,
});

function OfflinePreviewPicker({ onPick, reason }: { onPick: (id: string) => void; reason: string }) {
  return (
    <div className="flex min-h-dvh items-center justify-center p-4">
      <Panel className="flex max-w-md flex-col gap-4 p-6">
        <p className="text-sm text-platinum/80">{reason}</p>
        <h1 className="font-display text-lg">{t("table.offlinePreview")}</h1>
        <p className="text-sm text-platinum/60">{t("table.offlinePreviewHint")}</p>
        <div className="flex flex-col gap-2">
          {ARENAS.filter((a) => IMPLEMENTED_ARENAS.has(a.id)).map((a) => (
            <Button key={a.id} onClick={() => onPick(a.id)}>{t("table.previewArena", { name: a.name })}</Button>
          ))}
        </div>
        <Link href="/" className="text-sm text-champagne underline-offset-2 hover:underline">{t("common.back")}</Link>
      </Panel>
    </div>
  );
}

export function TableView({ roomId }: { roomId: string }) {
  const router = useRouter();
  const hydrated = useSession((s) => s.hydrated);
  const token = useSession((s) => s.token);
  const player = useSession((s) => s.player);
  const rooms = useRooms();
  const avatar = useAvatarConfig();
  const [preview, setPreview] = useState<string | null>(null);
  const [mode, setMode] = useState<CameraMode>("cinematic");
  const [focusSeat, setFocusSeat] = useState<number | null>(null);
  const [demo, setDemo] = useState({ active: false, cycle: 0 });
  const [ownCards, setOwnCards] = useState<[Card, Card] | null>(null);
  const reducedMotion = useReducedMotion();

  const room = rooms.data?.find((r) => r.id === roomId);
  const online = REALTIME_ENABLED && !!room && !!token && !preview;
  useRoomMembership(online ? roomId : null);

  const roster = useRoom((s) => s.roster);
  const mySlot = useRoom((s) => s.mySlot);
  const connection = useRoom((s) => s.connection);
  const connectionDetail = useRoom((s) => s.connectionDetail);
  const facialTrackingAllowed = useRoom((s) => s.facialTrackingAllowed);
  const sharingEnabled = useSettings((s) => s.sharingEnabled);
  const camera = useTracking((s) => s.camera);

  const arena: ArenaDefinition | undefined = getArena(preview ?? room?.arenaId ?? "") ?? (room ? ARENAS[0] : undefined);
  const maxSeats: SeatCount = room?.maxSeats === 9 ? 9 : 6;
  const myConfig = avatar.data ?? DEFAULT_AVATAR;

  const occupants = useMemo<SeatOccupant[]>(() => {
    if (online && roster.length) {
      return roster.map((m) => {
        const isMe = m.slot === mySlot;
        return {
          seat: seatForSlot(m.slot, mySlot, maxSeats),
          slot: m.slot,
          playerId: m.playerId,
          nick: m.nick,
          sharing: m.sharing,
          isMe,
          config: isMe ? myConfig : standInAvatar(m.playerId),
          driver: isMe ? localDriver : remoteDriver(m.slot),
          connected: true,
        };
      });
    }
    // Not seated yet (or offline preview): show only yourself, locally.
    return [{
      seat: 0, slot: -1, playerId: player?.id ?? "local-preview", nick: player?.nickname ?? t("table.you"),
      sharing: sharingEnabled && camera === "on", isMe: true, config: myConfig, driver: localDriver, connected: connection === "ready",
    }];
  }, [online, roster, mySlot, maxSeats, myConfig, player, sharingEnabled, camera, connection]);

  const onFocus = useCallback((seat: number) => {
    setFocusSeat(seat);
    setMode("focus");
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
      const idx = Number(e.key) - 1;
      if (idx >= 0 && idx < CAMERA_MODES.length) setMode(CAMERA_MODES[idx]!);
      if (e.key === "Escape") setMode((m) => (m === "focus" ? "cinematic" : m));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    if (mode === "focus" && focusSeat === null) {
      const other = occupants.find((o) => !o.isMe);
      if (other) setFocusSeat(other.seat);
    }
  }, [mode, focusSeat, occupants]);

  if (!hydrated || (rooms.isLoading && !preview)) {
    return <div className="flex min-h-dvh items-center justify-center"><Spinner /></div>;
  }
  if (!preview && rooms.isError) {
    const unreachable = rooms.error instanceof ApiError && rooms.error.unreachable;
    return <OfflinePreviewPicker onPick={setPreview} reason={unreachable ? t("api.unreachable") : t("api.error")} />;
  }
  if (!preview && !room) return <OfflinePreviewPicker onPick={setPreview} reason={t("table.roomNotFound")} />;
  if (!arena) return null;

  return (
    <main className="relative h-dvh w-full overflow-hidden bg-obsidian">
      <h1 className="sr-only">{`${arena.name} — ${room?.name ?? t("table.offlinePreview")}`}</h1>
      <TableScene arena={arena} maxSeats={maxSeats} occupants={occupants} mode={mode} focusSeat={focusSeat}
        onFocus={onFocus} demo={demo} onOwnCards={setOwnCards} reducedMotion={reducedMotion} />
      <div className="pointer-events-none absolute inset-0">
        <TableHud
          arenaName={arena.name}
          tableName={room?.name ?? t("table.offlinePreview")}
          tableId={room?.id ?? roomId}
          connection={online ? connection : "offline"}
          connectionDetail={connectionDetail}
          mode={mode}
          onMode={(m) => { setMode(m); if (m !== "focus") setFocusSeat(null); }}
          demoActive={demo.active}
          onToggleDemo={() => setDemo((d) => ({ active: !d.active, cycle: d.cycle + 1 }))}
          ownCards={demo.active ? ownCards : null}
          sharingAllowed={facialTrackingAllowed}
          online={online}
          onLeave={() => router.push("/")}
        />
      </div>
      {!token && !preview && (
        <div className="absolute inset-0 z-30 flex items-center justify-center bg-black/50 p-4">
          <div className="flex w-full max-w-sm flex-col gap-3">
            <p className="text-center text-sm text-platinum/80">{t("auth.required")}</p>
            <AuthPrompt />
          </div>
        </div>
      )}
    </main>
  );
}
