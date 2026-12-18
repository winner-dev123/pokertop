"use client";
import {
  ARENAS, type ArenaDefinition, type AvatarConfig, DEFAULT_AVATAR, getArena, type PlayTableActionRequest, type PokerTableView,
} from "@pokertop/shared";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { AuthPrompt } from "@/components/auth/AuthPrompt";
import { Button, Panel, Spinner } from "@/components/ui/primitives";
import { t } from "@/i18n";
import { ApiError } from "@/lib/api/client";
import { useAvatarConfig, useRooms } from "@/lib/api/hooks";
import { AvatarDriver } from "@/lib/avatar/driver";
import { botAvatar } from "@/lib/avatar/presets";
import { localDriver } from "@/lib/face/localTracking";
import { formatChips } from "@/lib/play/cards";
import { usePlayTable } from "@/lib/play/usePlayTable";
import { remoteDriver } from "@/lib/realtime/hub";
import { REALTIME_ENABLED } from "@/lib/config";
import { useRoomMembership } from "@/lib/realtime/useRealtime";
import { useRoom } from "@/lib/stores/room";
import { useSession } from "@/lib/stores/session";
import { useSettings } from "@/lib/stores/settings";
import { useTracking } from "@/lib/stores/tracking";
import { CAMERA_MODES, type CameraMode } from "@/lib/table/camera";
import type { SeatCount } from "@/lib/table/seats";
import { useReducedMotion } from "@/lib/useReducedMotion";
import { BuyInModal, handResult, PlayControls } from "./PlayControls";
import type { SeatOccupant } from "./Seats";
import { IMPLEMENTED_ARENAS } from "./TableScene";
import { TableHud } from "./TableHud";

const TableScene = dynamic(() => import("./TableScene"), {
  ssr: false,
  loading: () => <div className="absolute inset-0 flex items-center justify-center"><Spinner /></div>,
});

// Stable per-player looks and idle drivers (identity matters: a new config object reloads the avatar).
const lookCache = new Map<string, AvatarConfig>();
const idleDrivers = new Map<string, AvatarDriver>();
/** Bots, and players who never saved an avatar, get one of the rigged catalog characters. */
function cachedLook(playerId: string): AvatarConfig {
  let c = lookCache.get(playerId);
  if (!c) lookCache.set(playerId, (c = botAvatar(playerId)));
  return c;
}
function idleDriver(playerId: string): AvatarDriver {
  let d = idleDrivers.get(playerId);
  if (!d) idleDrivers.set(playerId, (d = new AvatarDriver()));
  return d;
}

/** Chips each seat won in the hand that just finished (for the nameplate highlight). */
function winnings(view: PokerTableView): Map<number, number> {
  const won = new Map<number, number>();
  if (view.handInProgress) return won;
  for (const e of view.events) {
    if (e.type !== "pot-award") continue;
    e.seats.forEach((s, i) => won.set(s, (won.get(s) ?? 0) + (e.amounts[i] ?? 0)));
  }
  return won;
}

function errorText(err: unknown): string | null {
  if (!err) return null;
  if (err instanceof ApiError) return err.unreachable ? t("api.unreachable") : err.message || t("api.error");
  return t("api.error");
}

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
  const [sitSeat, setSitSeat] = useState<number | null>(null);
  const [topUpOpen, setTopUpOpen] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const reducedMotion = useReducedMotion();

  const room = rooms.data?.find((r) => r.id === roomId);
  const online = REALTIME_ENABLED && !!room && !!token && !preview;
  useRoomMembership(online ? roomId : null);

  const table = usePlayTable(room && !preview ? roomId : null);
  const data = table.query.data ?? null;
  const view = data?.view ?? null;
  const clockOffset = data ? data.serverTime - table.query.dataUpdatedAt : 0;
  const mySeat = view?.viewerSeat ?? null;

  const roster = useRoom((s) => s.roster);
  const connection = useRoom((s) => s.connection);
  const connectionDetail = useRoom((s) => s.connectionDetail);
  const facialTrackingAllowed = useRoom((s) => s.facialTrackingAllowed);
  const sharingEnabled = useSettings((s) => s.sharingEnabled);
  const camera = useTracking((s) => s.camera);

  const arena: ArenaDefinition | undefined = getArena(preview ?? room?.arenaId ?? "") ?? (room ? ARENAS[0] : undefined);
  const maxSeats: SeatCount = room?.maxSeats === 9 ? 9 : 6;
  const myConfig = avatar.data ?? DEFAULT_AVATAR;
  const mySharing = sharingEnabled && camera === "on" && (!online || facialTrackingAllowed);

  const occupants = useMemo<SeatOccupant[]>(() => {
    if (view) {
      const won = winnings(view);
      const byPlayer = new Map(roster.map((m) => [m.playerId, m]));
      return view.seats.flatMap((s): SeatOccupant[] => {
        if (!s) return [];
        const isMe = !!player && s.playerId === player.id;
        const member = byPlayer.get(s.playerId);
        return [{
          seat: s.seatIndex,
          slot: member?.slot ?? -1,
          playerId: s.playerId,
          nick: s.name,
          sharing: isMe ? mySharing : !!member?.sharing,
          isMe,
          config: isMe ? myConfig : s.isBot ? cachedLook(s.playerId) : data!.avatars[s.playerId] ?? cachedLook(s.playerId),
          driver: isMe ? localDriver : member ? remoteDriver(member.slot) : idleDriver(s.playerId),
          connected: s.isBot || isMe || !!member || !online,
          play: {
            stack: s.stack, lastAction: s.lastAction, folded: s.folded, allIn: s.allIn, sittingOut: s.sittingOut, isBot: s.isBot,
            toAct: view.handInProgress && view.toAct === s.seatIndex,
            deadline: view.toAct === s.seatIndex && view.actionDeadline !== null ? view.actionDeadline - clockOffset : null,
            won: won.get(s.seatIndex) ?? 0,
          },
        }];
      });
    }
    // No table state (offline preview / API down): show only yourself, locally.
    return [{
      seat: 0, slot: -1, playerId: player?.id ?? "local-preview", nick: player?.nickname ?? t("table.you"),
      sharing: mySharing, isMe: true, config: myConfig, driver: localDriver, connected: connection === "ready",
    }];
  }, [view, data, roster, player, mySharing, myConfig, online, clockOffset, connection]);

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

  const run = <A,>(m: { mutate: (a: A, o: { onSuccess: () => void; onError: (e: unknown) => void }) => void }, arg: A, after?: () => void) => {
    setActionError(null);
    m.mutate(arg, { onSuccess: () => after?.(), onError: (e) => setActionError(errorText(e)) });
  };
  const act = (a: PlayTableActionRequest) => run(table.act, a);
  const requestSit = (seat?: number) => {
    const free = seat ?? view?.seats.findIndex((s) => s === null) ?? -1;
    if (free >= 0) setSitSeat(free);
  };
  const leaveTable = () => {
    if (mySeat !== null) table.leave.mutate(undefined, { onSettled: () => router.push("/") });
    else router.push("/");
  };
  const pending = table.sit.isPending || table.act.isPending || table.leave.isPending || table.topUp.isPending || table.sitOut.isPending;

  if (!hydrated || (rooms.isLoading && !preview)) {
    return <div className="flex min-h-dvh items-center justify-center"><Spinner /></div>;
  }
  if (!preview && rooms.isError) {
    const unreachable = rooms.error instanceof ApiError && rooms.error.unreachable;
    return <OfflinePreviewPicker onPick={setPreview} reason={unreachable ? t("api.unreachable") : t("api.error")} />;
  }
  if (!preview && !room) return <OfflinePreviewPicker onPick={setPreview} reason={t("table.roomNotFound")} />;
  if (!arena) return null;

  const stakes = data ? data.stakes : room?.stakes;
  const me = view && mySeat !== null ? view.seats[mySeat] : null;
  return (
    <main className="relative h-dvh w-full overflow-hidden bg-obsidian">
      <h1 className="sr-only">{`${arena.name} — ${room?.name ?? t("table.offlinePreview")}`}</h1>
      <TableScene arena={arena} maxSeats={maxSeats} occupants={occupants} mode={mode} focusSeat={focusSeat}
        onFocus={onFocus} table={view} mySeat={mySeat ?? 0} reducedMotion={reducedMotion}
        onSit={token && view && mySeat === null ? (s) => requestSit(s) : undefined} />
      <div className="pointer-events-none absolute inset-0">
        <TableHud
          arenaName={arena.name}
          tableName={room?.name ?? t("table.offlinePreview")}
          tableId={room?.id ?? roomId}
          connection={online ? connection : "offline"}
          connectionDetail={connectionDetail}
          mode={mode}
          onMode={(m) => { setMode(m); if (m !== "focus") setFocusSeat(null); }}
          stakes={stakes ? t("play.stakes", { sb: formatChips(stakes.smallBlind), bb: formatChips(stakes.bigBlind) }) : null}
          banner={data ? handResult(data) : null}
          controls={data && token ? (
            <PlayControls data={data} clockOffset={clockOffset} myName={player?.nickname ?? ""} pending={pending} error={actionError}
              onAct={act} onRequestSit={() => requestSit()} onStandUp={() => run(table.leave, undefined)}
              onSitOut={(v) => run(table.sitOut, v)} onTopUp={() => setTopUpOpen(true)} />
          ) : table.query.isError ? (
            <Panel className="px-4 py-3 text-sm text-platinum/70">{errorText(table.query.error)}</Panel>
          ) : null}
          sharingAllowed={facialTrackingAllowed}
          online={online}
          onLeave={leaveTable}
        />
      </div>
      {data && (
        <BuyInModal open={sitSeat !== null} onClose={() => setSitSeat(null)}
          title={t("play.sitTitle", { n: (sitSeat ?? 0) + 1 })}
          min={data.stakes.minBuyIn} max={data.stakes.maxBuyIn} balance={data.playChips ?? 0}
          confirmLabel={t("play.sitDown")} pending={table.sit.isPending} error={actionError}
          onConfirm={(buyIn) => run(table.sit, { seat: sitSeat!, buyIn }, () => setSitSeat(null))} />
      )}
      {data && me && (
        <BuyInModal open={topUpOpen} onClose={() => setTopUpOpen(false)} title={t("play.topUp")}
          min={Math.max(1, data.stakes.minBuyIn - me.stack)} max={data.stakes.maxBuyIn - me.stack} balance={data.playChips ?? 0}
          confirmLabel={t("play.topUp")} pending={table.topUp.isPending} error={actionError}
          onConfirm={(amount) => run(table.topUp, amount, () => setTopUpOpen(false))} />
      )}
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
