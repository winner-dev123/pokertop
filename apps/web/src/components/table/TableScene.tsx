"use client";
import type { ArenaDefinition, PokerTableView } from "@pokertop/shared";
import { useMemo } from "react";
import { GRAPHICS_PROFILES } from "@/lib/graphics";
import { useSettings } from "@/lib/stores/settings";
import { type CameraMode, cameraShot } from "@/lib/table/camera";
import { type SeatCount, seatLayout, tableDims } from "@/lib/table/seats";
import { CameraRig } from "../three/CameraRig";
import { PostFX } from "../three/PostFX";
import { SceneCanvas } from "../three/SceneCanvas";
import { ViewFill } from "../three/ViewFill";
import { FallbackArena } from "./arenas/FallbackArena";
import { ManhattanPenthouse } from "./arenas/ManhattanPenthouse";
import { TheUnderground } from "./arenas/TheUnderground";
import { LiveTable } from "./LiveTable";
import { type SeatOccupant, Seats } from "./Seats";
import { PokerTable } from "./TableObjects";

/** Arenas with a bespoke environment in this client build. Others use the shared shell. */
export const IMPLEMENTED_ARENAS = new Set(["manhattan-penthouse", "the-underground"]);

export interface TableSceneProps {
  arena: ArenaDefinition;
  maxSeats: SeatCount;
  occupants: SeatOccupant[];
  mode: CameraMode;
  focusSeat: number | null;
  onFocus: (seat: number) => void;
  /** Live play-chip hand (null = no table state, e.g. offline preview). */
  table: PokerTableView | null;
  /** Seat the camera belongs to (your seat, or 0 while watching). */
  mySeat: number;
  onSit?: (seat: number) => void;
  reducedMotion: boolean;
}

function TableContent(p: TableSceneProps) {
  const quality = useSettings((s) => s.graphics);
  const profile = GRAPHICS_PROFILES[quality];
  const dims = useMemo(() => tableDims(p.maxSeats), [p.maxSeats]);
  const seats = useMemo(() => seatLayout(p.maxSeats, dims), [p.maxSeats, dims]);
  const shot = useMemo(() => cameraShot(p.mode, seats, dims, p.mySeat, p.focusSeat), [p.mode, seats, dims, p.mySeat, p.focusSeat]);
  const animate = !p.reducedMotion;
  const { key, accent, ambient } = p.arena.lighting;

  return (
    <>
      {p.arena.id === "manhattan-penthouse" ? (
        <ManhattanPenthouse profile={profile} accent={accent} keyColor={key} ambient={ambient} animate={animate} />
      ) : p.arena.id === "the-underground" ? (
        <TheUnderground profile={profile} accent={accent} keyColor={key} ambient={ambient} animate={animate} />
      ) : (
        <FallbackArena arena={p.arena} profile={profile} />
      )}
      <ViewFill />
      <PokerTable dims={dims} feltColor={p.arena.feltColor} accent={accent} />
      <Seats seats={seats} occupants={p.occupants} accent={accent} detail={profile.avatarDetail}
        hideOwnHead={p.mode === "first"} focusSeat={p.mode === "focus" ? p.focusSeat : null} onFocus={p.onFocus}
        onSit={p.onSit} actionTimeoutMs={p.table?.config.actionTimeoutMs} />
      {p.table && <LiveTable view={p.table} seats={seats} dims={dims} instant={p.reducedMotion} />}
      <CameraRig shot={shot} instant={p.reducedMotion} sway={p.mode === "cinematic" ? 0.5 : 0} parallax={p.mode === "cinematic" ? 0.25 : 0} />
      <PostFX />
    </>
  );
}

export default function TableScene(props: TableSceneProps) {
  return (
    <SceneCanvas label={props.arena.name} camera={{ position: [0, 2.5, 4], fov: 42 }}>
      <TableContent {...props} />
    </SceneCanvas>
  );
}
