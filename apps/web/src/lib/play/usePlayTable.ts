"use client";
import type { PlayChipBalance, PlayTableActionRequest, PlayTableResponse } from "@pokertop/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { authed } from "../api/hooks";
import { useRoom } from "../stores/room";
import { useSession } from "../stores/session";

const POLL_MS = 1_000;
const key = (roomId: string, token: string | null) => ["play-table", roomId, token] as const;

/**
 * Live play-chip table. Polls every second while open (the server advances bot turns, timers and
 * the next deal lazily on reads, and uses the poll to know a seated player is still here) and
 * refetches immediately when the realtime socket says the table changed.
 */
export function usePlayTable(roomId: string | null) {
  const token = useSession((s) => s.token);
  const qc = useQueryClient();
  const query = useQuery({
    queryKey: key(roomId ?? "", token),
    enabled: !!roomId,
    refetchInterval: POLL_MS,
    refetchIntervalInBackground: true,
    retry: 1,
    queryFn: () => authed<PlayTableResponse>(`/api/play/tables/${encodeURIComponent(roomId!)}`),
    // Never let an older poll overwrite a newer state (mutations and polls can cross).
    structuralSharing: (prev, next) => {
      const p = prev as PlayTableResponse | undefined;
      const n = next as PlayTableResponse;
      return p && p.version > n.version ? p : n;
    },
  });

  const pushed = useRoom((s) => s.tableVersion);
  const pushedRoom = useRoom((s) => s.roomId);
  const last = useRef(0);
  useEffect(() => {
    if (!roomId || pushedRoom !== roomId || pushed <= last.current) return;
    last.current = pushed;
    const have = qc.getQueryData<PlayTableResponse>(key(roomId, token))?.version ?? 0;
    if (pushed > have) void qc.invalidateQueries({ queryKey: key(roomId, token) });
  }, [pushed, pushedRoom, roomId, token, qc]);

  const apply = (res: PlayTableResponse) => {
    const prev = qc.getQueryData<PlayTableResponse>(key(res.roomId, token));
    if (!prev || prev.version <= res.version) qc.setQueryData(key(res.roomId, token), res);
    void qc.invalidateQueries({ queryKey: ["play-chips"] });
  };
  const post = (path: string, body?: unknown) =>
    authed<PlayTableResponse>(`/api/play/tables/${encodeURIComponent(roomId!)}/${path}`, { method: "POST", body });

  const sit = useMutation({ mutationFn: (b: { seat: number; buyIn: number }) => post("sit", b), onSuccess: apply });
  const act = useMutation({ mutationFn: (a: PlayTableActionRequest) => post("act", a), onSuccess: apply });
  const leave = useMutation({ mutationFn: () => post("leave"), onSuccess: apply });
  const topUp = useMutation({ mutationFn: (amount: number) => post("top-up", { amount }), onSuccess: apply });
  const sitOut = useMutation({ mutationFn: (sittingOut: boolean) => post("sit-out", { sittingOut }), onSuccess: apply });
  return { query, sit, act, leave, topUp, sitOut };
}

export function usePlayChips() {
  const token = useSession((s) => s.token);
  return useQuery({
    queryKey: ["play-chips", token],
    enabled: !!token,
    queryFn: () => authed<PlayChipBalance>("/api/play/chips"),
  });
}

export function useRefillPlayChips() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => authed<PlayChipBalance>("/api/play/chips/refill", { method: "POST" }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["play-chips"] }),
  });
}
