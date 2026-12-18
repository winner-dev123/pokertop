"use client";
import { useEffect } from "react";
import { useSession } from "../stores/session";
import { acquireRealtime, joinRoom, leaveRoom } from "./hub";

/** Keep the shared realtime connection open while the calling page is mounted. */
export function useRealtimePresence(enabled = true): void {
  const token = useSession((s) => s.token);
  useEffect(() => {
    if (!enabled || !token) return;
    return acquireRealtime(token);
  }, [token, enabled]);
}

/** Join a room for the lifetime of the calling component. */
export function useRoomMembership(roomId: string | null): void {
  const token = useSession((s) => s.token);
  useEffect(() => {
    if (!roomId || !token) return;
    const release = acquireRealtime(token);
    joinRoom(roomId);
    return () => {
      leaveRoom();
      release();
    };
  }, [roomId, token]);
}
