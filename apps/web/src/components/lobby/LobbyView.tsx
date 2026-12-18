"use client";
import { ARENAS, DEFAULT_AVATAR, type ArenaDefinition, getAvatarModel } from "@pokertop/shared";
import { AnimatePresence, motion } from "framer-motion";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useState } from "react";
import { Brand } from "@/components/shell/Brand";
import { ResponsibleGamingPanel } from "@/components/shell/ResponsibleGamingPanel";
import { SettingsPanel } from "@/components/shell/SettingsPanel";
import { TrackingControls, TrackingStatusBadge } from "@/components/shell/TrackingControls";
import { WalletChip, WalletPanel } from "@/components/shell/WalletSummary";
import { IMPLEMENTED_ARENAS } from "@/components/table/TableScene";
import { Badge, Button, Modal, Panel, SectionTitle, Spinner, cx } from "@/components/ui/primitives";
import { type MessageKey, t } from "@/i18n";
import { ApiError } from "@/lib/api/client";
import { useAvatarConfig, useMe, useRooms } from "@/lib/api/hooks";
import type { Room } from "@/lib/api/types";
import { useRealtimePresence } from "@/lib/realtime/useRealtime";
import { useSession } from "@/lib/stores/session";
import { useReducedMotion } from "@/lib/useReducedMotion";
import { AuthPrompt } from "../auth/AuthPrompt";
import type { LobbyFocus } from "./LobbyScene";

const LobbyScene = dynamic(() => import("./LobbyScene"), { ssr: false });

type Section = "play" | "cash" | "tournaments" | "private" | "friends" | "rankings" | "wallet" | "settings";

const NAV: Array<{ id: Section | "studio"; key: MessageKey }> = [
  { id: "play", key: "nav.play" },
  { id: "cash", key: "nav.cash" },
  { id: "tournaments", key: "nav.tournaments" },
  { id: "private", key: "nav.private" },
  { id: "studio", key: "nav.studio" },
  { id: "friends", key: "nav.friends" },
  { id: "rankings", key: "nav.rankings" },
  { id: "wallet", key: "nav.wallet" },
  { id: "settings", key: "nav.settings" },
];

const FOCUS: Record<Section, LobbyFocus> = {
  play: "home", cash: "wide", tournaments: "wide", private: "wide", friends: "close", rankings: "wide", wallet: "close", settings: "close",
};

function ArenaCard({ arena, rooms }: { arena: ArenaDefinition; rooms: Room[] }) {
  const open = rooms.filter((r) => r.arenaId === arena.id);
  const first = open[0];
  const implemented = IMPLEMENTED_ARENAS.has(arena.id);
  const { key, accent } = arena.lighting;
  const body = (
    <div className="relative h-40 w-60 shrink-0 overflow-hidden rounded-2xl border border-white/10 p-4 transition-transform hover:-translate-y-0.5"
      style={{ background: `radial-gradient(120% 90% at 80% 10%, ${key}33, transparent 60%), linear-gradient(160deg, ${arena.feltColor}cc, #0b0e13 75%)` }}>
      <div className="absolute inset-x-0 bottom-0 h-px" style={{ background: accent }} />
      <Badge tone={implemented ? "gold" : "neutral"}>{implemented ? t("lobby.fullEnvironment") : t("lobby.previewShell")}</Badge>
      <h3 className="mt-3 font-display text-base font-medium leading-tight">{arena.name}</h3>
      <p className="mt-1 text-xs text-platinum/60">{arena.tagline}</p>
      <p className="absolute bottom-3 left-4 text-[11px] text-platinum/55">
        {open.length ? `${open.length} · ${t("lobby.rooms")}` : t("lobby.noRooms")}
      </p>
    </div>
  );
  return first ? <Link href={`/table/${encodeURIComponent(first.id)}`} aria-label={`${arena.name}: ${t("lobby.join")}`}>{body}</Link> : <div>{body}</div>;
}

function RoomList() {
  const rooms = useRooms();
  if (rooms.isLoading) return <Spinner />;
  if (rooms.isError)
    return (
      <div className="flex items-center gap-3 text-sm">
        <span className="text-danger">{rooms.error instanceof ApiError && rooms.error.unreachable ? t("api.unreachable") : t("api.error")}</span>
        <Button size="sm" onClick={() => rooms.refetch()}>{t("common.retry")}</Button>
      </div>
    );
  const list = rooms.data ?? [];
  if (!list.length) return <p className="text-sm text-platinum/60">{t("lobby.noRooms")}</p>;
  return (
    <ul className="flex flex-col gap-2">
      {list.map((r) => {
        const arena = ARENAS.find((a) => a.id === r.arenaId);
        return (
          <li key={r.id} className="flex items-center justify-between gap-3 rounded-xl border border-white/8 bg-black/20 px-4 py-3">
            <div className="min-w-0">
              <div className="truncate font-medium">{r.name}</div>
              <div className="flex flex-wrap items-center gap-2 text-xs text-platinum/55">
                <span>{arena?.name ?? r.arenaId}</span>
                <span aria-hidden>·</span>
                <span className="font-mono">{t("lobby.seats", { players: r.players, max: r.maxSeats })}</span>
                <Badge tone={r.facialTrackingAllowed ? "cyan" : "neutral"}>{r.facialTrackingAllowed ? t("lobby.trackingAllowed") : t("lobby.trackingNotAllowed")}</Badge>
              </div>
            </div>
            <Link href={`/table/${encodeURIComponent(r.id)}`}
              className="inline-flex h-9 shrink-0 items-center rounded-xl bg-champagne px-4 text-sm font-medium text-obsidian hover:bg-champagne-soft">
              {t("lobby.join")}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

function ComingSoon({ body }: { body: MessageKey }) {
  return (
    <div className="flex flex-col gap-2">
      <Badge tone="neutral" className="self-start">{t("common.comingSoon")}</Badge>
      <p className="text-sm text-platinum/70">{t(body)}</p>
    </div>
  );
}

export function LobbyView() {
  const hydrated = useSession((s) => s.hydrated);
  const token = useSession((s) => s.token);
  const player = useSession((s) => s.player);
  const clear = useSession((s) => s.clear);
  const avatar = useAvatarConfig();
  const rooms = useRooms();
  const reduced = useReducedMotion();
  const [section, setSection] = useState<Section>("play");
  const [rgOpen, setRgOpen] = useState(false);
  useRealtimePresence();

  const sectionTitle = NAV.find((n) => n.id === section)!.key;

  const content = (() => {
    switch (section) {
      case "play":
        return (
          <div className="flex flex-col gap-5">
            <section className="flex flex-col gap-3">
              <SectionTitle>{t("lobby.arenas")}</SectionTitle>
              <div className="-mx-1 flex gap-3 overflow-x-auto px-1 pb-2">
                {ARENAS.map((a) => <ArenaCard key={a.id} arena={a} rooms={rooms.data ?? []} />)}
              </div>
            </section>
            <section className="flex flex-col gap-3">
              <SectionTitle>{t("lobby.rooms")}</SectionTitle>
              <p className="text-xs text-platinum/55">{t("lobby.roomsHint")}</p>
              <RoomList />
            </section>
          </div>
        );
      case "cash":
        return (<div className="flex flex-col gap-4"><p className="text-sm text-platinum/70">{t("lobby.cash.body")}</p><RoomList /></div>);
      case "tournaments": return <ComingSoon body="lobby.tournaments.body" />;
      case "private": return <ComingSoon body="lobby.private.body" />;
      case "friends": return <ComingSoon body="lobby.friends.body" />;
      case "rankings": return <ComingSoon body="lobby.rankings.body" />;
      case "wallet": return <WalletPanel />;
      case "settings":
        return (
          <div className="flex flex-col gap-6">
            <SettingsPanel />
            <section className="flex flex-col gap-3"><SectionTitle>{t("tracking.status")}</SectionTitle><TrackingControls /></section>
            <Button variant="secondary" onClick={() => setRgOpen(true)}>{t("rg.title")}</Button>
          </div>
        );
    }
  })();

  return (
    <main className="relative min-h-dvh w-full overflow-hidden bg-obsidian">
      <div className="fixed inset-0">
        {hydrated && (
          <LobbyScene config={avatar.data ?? DEFAULT_AVATAR} seed={player?.id ?? "guest-preview"} focus={FOCUS[section]} reducedMotion={reduced} />
        )}
      </div>
      <div className="pointer-events-none fixed inset-0 bg-gradient-to-r from-transparent via-transparent to-obsidian/80" aria-hidden />

      <div className="relative z-10 flex min-h-dvh flex-col">
        <header className="flex flex-wrap items-center gap-3 px-4 py-3 sm:px-8 sm:py-5">
          <Brand />
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <TrackingStatusBadge />
            <StaffLink />
            <WalletChip />
            {token && player && (
              <span className="flex items-center gap-2 rounded-full border border-white/10 bg-black/30 px-3 py-1 text-xs">
                <span className="max-w-32 truncate">{player.nickname}</span>
                <button type="button" className="text-platinum/55 hover:text-platinum" onClick={clear}>{t("common.signOut")}</button>
              </span>
            )}
          </div>
        </header>

        <div className="flex flex-1 flex-col gap-4 px-4 pb-6 sm:px-8 lg:flex-row lg:items-start">
          <nav aria-label={t("nav.primary")} className="glass flex shrink-0 gap-1 overflow-x-auto rounded-2xl p-2 lg:w-52 lg:flex-col">
            {NAV.map((n) =>
              n.id === "studio" ? (
                <Link key={n.id} href="/studio" className="whitespace-nowrap rounded-xl px-3 py-2 text-sm text-platinum/80 hover:bg-white/5 hover:text-platinum">
                  {t(n.key)}
                </Link>
              ) : (
                <button key={n.id} type="button" onClick={() => setSection(n.id as Section)} aria-current={section === n.id ? "page" : undefined}
                  className={cx("whitespace-nowrap rounded-xl px-3 py-2 text-left text-sm transition-colors",
                    section === n.id ? "bg-champagne/15 text-champagne" : "text-platinum/80 hover:bg-white/5 hover:text-platinum")}>
                  {t(n.key)}
                </button>
              ),
            )}
          </nav>

          <div className="hidden flex-1 lg:block" aria-hidden />

          <div className="flex w-full flex-col gap-4 lg:w-[min(560px,46vw)]">
            <div>
              <p className="text-xs uppercase tracking-[0.25em] text-champagne/80">{t("brand.tagline")}</p>
              <h1 className="font-display text-2xl font-medium sm:text-3xl">
                {player ? t("lobby.welcome", { name: player.nickname }) : t("lobby.welcomeGuest")}
              </h1>
            </div>
            {hydrated && !token && <AuthPrompt />}
            <AnimatePresence mode="wait">
              <motion.div key={section} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={{ duration: 0.25 }}>
                <Panel className="max-h-[62dvh] overflow-y-auto p-5">
                  <h2 className="mb-4 font-display text-lg font-medium">{t(sectionTitle)}</h2>
                  {content}
                </Panel>
              </motion.div>
            </AnimatePresence>
            <div className="flex flex-wrap items-center gap-3 text-[11px] text-platinum/40">
              {!getAvatarModel(avatar.data?.baseModel) && <span>{t("studio.procedural")} — {t("studio.proceduralHint")}</span>}
              <button type="button" onClick={() => setRgOpen(true)} className="text-champagne/80 underline-offset-2 hover:underline">{t("rg.title")}</button>
            </div>
          </div>
        </div>
      </div>

      <Modal open={rgOpen} onClose={() => setRgOpen(false)} title={t("rg.title")} wide>
        <ResponsibleGamingPanel />
      </Modal>
    </main>
  );
}

/** Only rendered for staff. Uses /api/me's staffRoles so ordinary players never trigger a 403. */
function StaffLink() {
  const me = useMe();
  if (!me.data?.staffRoles?.length) return null;
  return (
    <Link href="/admin" className="rounded-full border border-digital/40 bg-digital/10 px-3 py-1 text-xs text-digital hover:bg-digital/20">
      {t("admin.link")}
    </Link>
  );
}
