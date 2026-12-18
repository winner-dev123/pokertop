"use client";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ResponsibleGamingStatus } from "../responsibleGaming";
import { useSession } from "../stores/session";
import { ApiError } from "./client";
import { authed } from "./hooks";
import type { WalletBalance, WalletTransaction } from "./types";

export type StaffRole = "support" | "finance" | "admin";
export type Permission = "players:read" | "players:status" | "players:close" | "wallet:adjust" | "ledger:read" | "audit:read";
export type PlayerStatus = "active" | "suspended" | "self_excluded" | "closed";

export interface StaffMe { id: string; nickname: string; roles: StaffRole[]; permissions: Permission[] }
export interface PlayerSummary { id: string; nickname: string; status: PlayerStatus; createdAt: string; email: string | null; emailVerified: boolean }
export interface AuditEntry {
  id: string; at: string; actor: string; action: string; targetPlayerId: string | null; targetNickname: string | null;
  reason: string; details: Record<string, unknown>;
}
export interface PlayerDetail {
  id: string; nickname: string; status: PlayerStatus; currency: string; createdAt: string;
  account: { email: string; emailVerifiedAt: string | null; dateOfBirth: string; country: string; passwordChangedAt: string | null } | null;
  wallets: WalletBalance[];
  transactions: WalletTransaction[];
  responsibleGaming: ResponsibleGamingStatus;
  staffRoles: StaffRole[];
  audit: AuditEntry[];
}
export interface Reconciliation { at: string; ok: boolean; mismatches: { playerId: string; currency: string; balance: number; ledgerSum: number }[] }

const noRetryOn4xx = (count: number, err: unknown) => count < 2 && !(err instanceof ApiError && err.status >= 400 && err.status < 500);

/** null data + 403 error ⇒ signed in but not staff. */
export function useStaffMe() {
  const token = useSession((s) => s.token);
  return useQuery({
    queryKey: ["admin", "me", token],
    enabled: !!token,
    retry: noRetryOn4xx,
    staleTime: 60_000,
    queryFn: () => authed<StaffMe>("/api/admin/me"),
  });
}

export function useAdminSearch(q: string, enabled: boolean) {
  return useQuery({
    queryKey: ["admin", "search", q],
    enabled,
    retry: noRetryOn4xx,
    placeholderData: keepPreviousData,
    queryFn: () => authed<PlayerSummary[]>(`/api/admin/players?q=${encodeURIComponent(q)}`),
  });
}

export function useAdminPlayer(id: string | null) {
  return useQuery({
    queryKey: ["admin", "player", id],
    enabled: !!id,
    retry: noRetryOn4xx,
    queryFn: () => authed<PlayerDetail>(`/api/admin/players/${encodeURIComponent(id!)}`),
  });
}

function useAdminMutation<TBody, TResult>(path: (id: string) => string, id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: TBody) => authed<TResult>(path(id), { method: "POST", body }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["admin"] }),
  });
}

export const useSetPlayerStatus = (id: string) =>
  useAdminMutation<{ status: "active" | "suspended" | "closed"; reason: string }, PlayerDetail>((p) => `/api/admin/players/${p}/status`, id);

export const useAdjustBalance = (id: string) =>
  useAdminMutation<{ amount: number; currency: string; reason: string; idempotencyKey: string }, { balance: number; currency: string; duplicate: boolean }>(
    (p) => `/api/admin/players/${p}/adjustments`, id,
  );

export function useAuditLog(enabled: boolean) {
  return useQuery({
    queryKey: ["admin", "audit"],
    enabled,
    retry: noRetryOn4xx,
    queryFn: () => authed<AuditEntry[]>("/api/admin/audit?limit=100"),
  });
}

export function useReconciliation(enabled: boolean) {
  return useQuery({
    queryKey: ["admin", "reconciliation"],
    enabled,
    retry: noRetryOn4xx,
    queryFn: () => authed<Reconciliation>("/api/admin/reconciliation"),
  });
}

/** Fresh idempotency key per intended adjustment (stable across retries of that same submit). */
export function newIdempotencyKey(): string {
  return `adj-${crypto.randomUUID()}`;
}
