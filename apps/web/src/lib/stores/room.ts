"use client";
import type { RosterMember } from "@pokertop/shared";
import { create } from "zustand";
import type { ConnectionState } from "../realtime/RealtimeClient";

interface RoomState {
  connection: ConnectionState;
  connectionDetail: string | null;
  roomId: string | null;
  mySlot: number | null;
  myPlayerId: string | null;
  facialTrackingAllowed: boolean;
  roster: RosterMember[];
  lastError: { code: string; message: string } | null;
}

export const initialRoomState: RoomState = {
  connection: "idle",
  connectionDetail: null,
  roomId: null,
  mySlot: null,
  myPlayerId: null,
  facialTrackingAllowed: false,
  roster: [],
  lastError: null,
};

export const useRoom = create<RoomState>()(() => ({ ...initialRoomState }));
