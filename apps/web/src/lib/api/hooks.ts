"use client";
import { type AvatarConfig, sanitizeAvatarConfig } from "@pokertop/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSession } from "../stores/session";
import { ApiError, type ApiOptions, apiFetch } from "./client";
import type { ExclusionDuration, LimitPeriod, ResponsibleGamingStatus } from "../responsibleGaming";
import type { GuestLoginResponse, PairingResponse, Player, Room, WalletBalance, WalletTransaction } from "./types";

/** Authenticated fetch that signs the user out locally if the token is rejected. */
export async function authed<T>(path: string, opts: Omit<ApiOptions, "token"> = {}): Promise<T> {
  const token = useSession.getState().token;
  try {
    return await apiFetch<T>(path, { ...opts, token });
  } catch (err) {
    if (err instanceof ApiError && err.status === 401 && token) useSession.getState().clear();
    throw err;
  }
}

const retry = (count: number, err: unknown) =>
  count < 2 && !(err instanceof ApiError && err.status >= 400 && err.status < 500);

export function useGuestLogin() {
  const setSession = useSession((s) => s.setSession);
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (nickname: string) => apiFetch<GuestLoginResponse>("/api/auth/guest", { method: "POST", body: { nickname } }),
    onSuccess: (res) => {
      setSession(res.token, res.player);
      void qc.invalidateQueries();
    },
  });
}

export function useMe() {
  const token = useSession((s) => s.token);
  const setPlayer = useSession((s) => s.setPlayer);
  return useQuery({
    queryKey: ["me", token],
    enabled: !!token,
    retry,
    queryFn: async () => {
      const p = await authed<Player>("/api/me");
      setPlayer(p);
      return p;
    },
  });
}

export function useAvatarConfig() {
  const token = useSession((s) => s.token);
  return useQuery({
    queryKey: ["avatar", token],
    enabled: !!token,
    retry,
    queryFn: async () => sanitizeAvatarConfig(await authed<unknown>("/api/avatar")),
  });
}

export function useSaveAvatar() {
  const qc = useQueryClient();
  const token = useSession((s) => s.token);
  return useMutation({
    mutationFn: async (cfg: AvatarConfig) =>
      sanitizeAvatarConfig(await authed<unknown>("/api/avatar", { method: "PUT", body: sanitizeAvatarConfig(cfg) })),
    onSuccess: (saved) => qc.setQueryData(["avatar", token], saved),
  });
}

export function useWallet() {
  const token = useSession((s) => s.token);
  return useQuery({
    queryKey: ["wallet", token],
    enabled: !!token,
    retry,
    queryFn: () => authed<{ wallets: WalletBalance[] }>("/api/wallet"),
  });
}

export function useTransactions(enabled = true) {
  const token = useSession((s) => s.token);
  return useQuery({
    queryKey: ["wallet-tx", token],
    enabled: !!token && enabled,
    retry,
    queryFn: () => authed<{ items: WalletTransaction[] }>("/api/wallet/transactions"),
  });
}

export function useRooms() {
  const token = useSession((s) => s.token);
  return useQuery({
    queryKey: ["rooms", token],
    retry,
    refetchInterval: 15_000,
    queryFn: () => authed<Room[]>("/api/rooms"),
  });
}

export function useCreatePairing() {
  return useMutation({ mutationFn: () => authed<PairingResponse>("/api/pairing", { method: "POST" }) });
}

export function useRevokePairing() {
  return useMutation({ mutationFn: () => authed<unknown>("/api/pairing/devices", { method: "DELETE" }) });
}

export function useEvenbeterSession() {
  return useMutation({ mutationFn: () => authed<{ url: string }>("/api/evenbeter/session", { method: "POST" }) });
}

// --- Responsible gaming --------------------------------------------------------

export function useResponsibleGaming(enabled = true) {
  const token = useSession((s) => s.token);
  return useQuery({
    queryKey: ["responsible-gaming", token],
    enabled: !!token && enabled,
    retry,
    queryFn: () => authed<ResponsibleGamingStatus>("/api/responsible-gaming"),
  });
}

export function useSetStakeLimit() {
  const qc = useQueryClient();
  const token = useSession((s) => s.token);
  return useMutation({
    mutationFn: (body: { period: LimitPeriod; amount: number | null }) =>
      authed<ResponsibleGamingStatus>("/api/responsible-gaming/limits", { method: "PUT", body }),
    onSuccess: (status) => qc.setQueryData(["responsible-gaming", token], status),
  });
}

export function useSelfExclude() {
  const qc = useQueryClient();
  const token = useSession((s) => s.token);
  return useMutation({
    mutationFn: (duration: ExclusionDuration) =>
      authed<ResponsibleGamingStatus>("/api/responsible-gaming/exclusion", { method: "POST", body: { duration } }),
    onSuccess: (status) => qc.setQueryData(["responsible-gaming", token], status),
  });
}

// --- Accounts ------------------------------------------------------------------

export interface DevMail {
  to: string;
  subject: string;
  text: string;
  link: string;
  sentAt: string;
}

/** Email + password; the API returns a session straight away. */
export function useRegister() {
  const setSession = useSession((s) => s.setSession);
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { email: string; password: string }) =>
      apiFetch<GuestLoginResponse>("/api/auth/register", { method: "POST", body }),
    onSuccess: (res) => {
      setSession(res.token, res.player);
      void qc.invalidateQueries();
    },
  });
}

export function useLogin() {
  const setSession = useSession((s) => s.setSession);
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { email: string; password: string }) => apiFetch<GuestLoginResponse>("/api/auth/login", { method: "POST", body }),
    onSuccess: (res) => {
      setSession(res.token, res.player);
      void qc.invalidateQueries();
    },
  });
}

export function useForgotPassword() {
  return useMutation({
    mutationFn: (email: string) => apiFetch<{ status: string }>("/api/auth/forgot-password", { method: "POST", body: { email } }),
  });
}

export function useResetPassword() {
  const setSession = useSession((s) => s.setSession);
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { token: string; password: string }) =>
      apiFetch<GuestLoginResponse>("/api/auth/reset-password", { method: "POST", body }),
    onSuccess: (res) => {
      setSession(res.token, res.player);
      void qc.invalidateQueries();
    },
  });
}

/** Dev-only outbox; any non-200 (404 in production) simply hides the panel. */
export function useDevOutbox(enabled = true) {
  return useQuery({
    queryKey: ["dev-outbox"],
    enabled,
    retry: false,
    refetchInterval: 4000,
    queryFn: () => apiFetch<{ messages: DevMail[] }>("/api/dev/outbox"),
  });
}
