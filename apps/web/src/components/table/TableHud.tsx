"use client";
import { useState } from "react";
import { Brand } from "@/components/shell/Brand";
import { ResponsibleGamingPanel } from "@/components/shell/ResponsibleGamingPanel";
import { AccessibilitySettings, GraphicsSettings } from "@/components/shell/SettingsPanel";
import { TrackingControls, TrackingStatusBadge } from "@/components/shell/TrackingControls";
import { WalletChip } from "@/components/shell/WalletSummary";
import { Badge, Button, Dot, Modal, Panel, SectionTitle, Segmented, cx } from "@/components/ui/primitives";
import { type MessageKey, t } from "@/i18n";
import { ApiError } from "@/lib/api/client";
import { useEvenbeterSession, useResponsibleGaming } from "@/lib/api/hooks";
import { type Card, cardLabel, isRed } from "@/lib/cards/deck";
import { isExclusionActive } from "@/lib/responsibleGaming";
import type { ConnectionState } from "@/lib/realtime/RealtimeClient";
import { useSession } from "@/lib/stores/session";
import { CAMERA_MODES, type CameraMode } from "@/lib/table/camera";
import { REALTIME_ENABLED } from "@/lib/config";
import { PairingModal } from "./PairingModal";

const SUIT_GLYPH = { s: "♠", h: "♥", d: "♦", c: "♣" } as const;

function HoleCard({ card, demo }: { card: Card | null; demo: boolean }) {
  if (!card) {
    return <div aria-hidden className="h-16 w-11 rounded-md border border-dashed border-white/15 bg-white/[0.02] sm:h-20 sm:w-14" />;
  }
  return (
    <div role="img" aria-label={`${cardLabel(card)}${demo ? ` (${t("table.demoLabel")})` : ""}`}
      className={cx("relative flex h-16 w-11 flex-col items-start rounded-md bg-[#f6f3ec] p-1 font-serif text-sm font-semibold shadow-lg sm:h-20 sm:w-14 sm:text-base",
        isRed(card.suit) ? "text-[#a3242a]" : "text-[#12161d]")}>
      <span className="leading-none">{card.rank}</span>
      <span className="leading-none">{SUIT_GLYPH[card.suit]}</span>
      <span className="absolute bottom-1 right-1 text-xl leading-none sm:text-2xl">{SUIT_GLYPH[card.suit]}</span>
    </div>
  );
}

export function connectionKey(c: ConnectionState): { key: MessageKey; tone: "on" | "off" | "warn" | "error" } {
  switch (c) {
    case "ready": return { key: "table.connected", tone: "on" };
    case "connecting":
    case "authenticating": return { key: "table.connecting", tone: "warn" };
    case "reconnecting": return { key: "table.reconnecting", tone: "warn" };
    case "failed": return { key: "table.failed", tone: "error" };
    default: return { key: "table.disconnected", tone: "off" };
  }
}

export interface TableHudProps {
  arenaName: string;
  tableName: string;
  tableId: string;
  connection: ConnectionState | "offline";
  connectionDetail: string | null;
  mode: CameraMode;
  onMode: (m: CameraMode) => void;
  demoActive: boolean;
  onToggleDemo: () => void;
  ownCards: [Card, Card] | null;
  sharingAllowed: boolean;
  online: boolean;
  onLeave: () => void;
}

const MODE_LABEL: Record<CameraMode, MessageKey> = {
  cinematic: "table.view.cinematic", first: "table.view.first", third: "table.view.third", overhead: "table.view.overhead", focus: "table.view.focus",
};

export function TableHud(p: TableHudProps) {
  const token = useSession((s) => s.token);
  const [panelOpen, setPanelOpen] = useState(false);
  const [pairOpen, setPairOpen] = useState(false);
  const [rgOpen, setRgOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const evenbeter = useEvenbeterSession();
  const rg = useResponsibleGaming();
  const excluded = isExclusionActive(rg.data?.exclusion);
  const conn = p.connection === "offline" ? { key: "table.disconnected" as MessageKey, tone: "off" as const } : connectionKey(p.connection);

  const playEvenbeter = () => {
    // Open synchronously (inside the click) so popup blockers allow it, then navigate.
    const w = window.open("", "_blank");
    evenbeter.mutate(undefined, {
      onSuccess: ({ url }) => {
        if (w) {
          w.opener = null;
          w.location.href = url;
        } else window.location.href = url;
      },
      onError: () => w?.close(),
    });
  };
  const evenbeterError = evenbeter.error instanceof ApiError
    ? evenbeter.error.status === 503 ? evenbeter.error.message || t("table.evenbeterUnavailable")
      : evenbeter.error.unreachable ? t("api.unreachable") : evenbeter.error.message
    : null;

  return (
    <>
      {/* Top bar */}
      <header className="pointer-events-auto absolute inset-x-0 top-0 z-20 flex flex-wrap items-center gap-x-4 gap-y-2 bg-gradient-to-b from-obsidian/85 via-obsidian/40 to-transparent px-3 pb-6 pt-2 sm:px-5 sm:pt-3">
        <Brand compact />
        <div className="flex min-w-0 max-w-[15rem] shrink flex-col overflow-hidden leading-tight sm:max-w-[20rem]">
          <span className="truncate font-display text-sm font-medium">{p.arenaName}</span>
          <span className="block truncate text-[11px] text-platinum/55">
            {t("table.table")}: {p.tableName} <span className="font-mono">#{p.tableId}</span>
          </span>
        </div>
        <div className="hidden items-center gap-2 text-[11px] text-platinum/60 md:flex">
          <Badge tone="gold">{t("table.sandbox")}</Badge>
          <span>{t("table.gameType")}: {t("table.gameTypePending")}</span>
          <span aria-hidden>·</span>
          <span>{t("table.stakes")}: <span className="font-mono">—</span></span>
        </div>
        <div className="ml-auto flex items-center gap-2">
          <WalletChip />
          <span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-black/30 px-3 py-1 text-xs" role="status" title={p.connectionDetail ?? undefined}>
            <Dot tone={conn.tone} /> {t(conn.key)}
          </span>
          <Button size="sm" variant="ghost" onClick={() => setSettingsOpen(true)} aria-label={t("nav.settings")}>⚙</Button>
          <Button size="sm" variant="ghost" onClick={p.onLeave}>{t("table.leave")}</Button>
        </div>
      </header>

      {/* Sandbox banner */}
      <div className="pointer-events-auto absolute left-1/2 top-16 z-10 w-[min(92vw,640px)] -translate-x-1/2 sm:top-[4.5rem]">
        <p role="note" className="rounded-full border border-champagne/35 bg-obsidian/70 px-4 py-1.5 text-center text-xs text-champagne backdrop-blur">
          {t("table.sandboxBanner")}
        </p>
      </div>

      {/* Bottom: cards, pot and actions */}
      <section aria-label={t("table.panel")} className="pointer-events-auto absolute inset-x-0 bottom-0 z-20 flex flex-col items-center gap-2 px-3 pb-3 sm:pb-5">
        <div className="flex items-center gap-3 text-xs text-platinum/70">
          <span>{t("table.pot")}: <span className="font-mono text-platinum">—</span></span>
          <span aria-hidden>·</span>
          <span>{t("table.sidePots")}: <span className="font-mono text-platinum">—</span></span>
        </div>
        <Panel className="flex w-full max-w-4xl flex-wrap items-center justify-center gap-3 px-3 py-3 sm:gap-5 sm:px-5">
          <div className="flex items-center gap-2" aria-label={t("table.yourCards")} role="group">
            <HoleCard card={p.ownCards?.[0] ?? null} demo={p.demoActive} />
            <HoleCard card={p.ownCards?.[1] ?? null} demo={p.demoActive} />
          </div>
          <div className="flex flex-col gap-2" title={t("table.actionsDisabled")}>
            <div className="flex gap-2">
              {(["table.fold", "table.check", "table.call", "table.raise"] as const).map((k) => (
                <Button key={k} disabled aria-disabled="true" variant={k === "table.raise" ? "primary" : "secondary"} className="min-w-16">{t(k)}</Button>
              ))}
            </div>
            <div className="flex items-center gap-2">
              <label htmlFor="bet" className="text-[11px] text-platinum/50">{t("table.betAmount")}</label>
              <input id="bet" type="range" disabled className="flex-1 opacity-40" aria-describedby="actions-disabled" />
              <span className="font-mono text-xs text-platinum/40">—</span>
            </div>
            <p id="actions-disabled" className="sr-only">{t("table.actionsDisabled")}</p>
          </div>
          <div className="flex h-12 w-12 items-center justify-center rounded-full border-2 border-white/10 font-mono text-xs text-platinum/40" role="timer" aria-label={t("table.timer")}>—</div>
          <div className="flex flex-col gap-2">
            <Button size="sm" variant={p.demoActive ? "primary" : "secondary"} onClick={p.onToggleDemo} aria-pressed={p.demoActive}>
              {p.demoActive ? t("table.demoDealStop") : t("table.demoDeal")}
            </Button>
            <Button size="sm" variant="secondary" disabled={!token || excluded || evenbeter.isPending} onClick={playEvenbeter}
              title={excluded ? t("rg.playBlocked") : undefined}>
              {evenbeter.isPending ? t("table.evenbeterOpening") : t("table.playEvenbeter")}
            </Button>
          </div>
        </Panel>
        {excluded && <p role="status" className="text-xs text-champagne">{t("rg.playBlocked")}</p>}
        {evenbeterError && !excluded && <p role="alert" className="text-xs text-champagne">{evenbeterError}</p>}
      </section>

      {/* Secondary controls */}
      <div className="pointer-events-auto absolute right-3 top-28 z-20 sm:right-5">
        <Button size="sm" variant="secondary" onClick={() => setPanelOpen((v) => !v)} aria-expanded={panelOpen} aria-controls="table-side-panel">
          {t("table.panel")}
        </Button>
      </div>
      {panelOpen && (
        <aside id="table-side-panel" className="pointer-events-auto absolute right-3 top-40 bottom-44 z-20 w-[min(92vw,340px)] overflow-y-auto sm:right-5">
          <Panel className="flex flex-col gap-6 p-4">
            <section className="flex flex-col gap-2">
              <SectionTitle>{t("table.camera")}</SectionTitle>
              <Segmented<CameraMode> label={t("table.camera")} value={p.mode} onChange={p.onMode}
                options={CAMERA_MODES.map((m) => ({ value: m, label: t(MODE_LABEL[m]) }))} />
              <p className="text-xs text-platinum/50">{t("table.focusHint")} (1–5)</p>
            </section>
            <section className="flex flex-col gap-3">
              <SectionTitle>{t("tracking.status")}</SectionTitle>
              <TrackingControls showSharing={p.online} sharingAllowed={p.sharingAllowed} />
              <Button variant="secondary" disabled={!token || !REALTIME_ENABLED} onClick={() => setPairOpen(true)}>{t("table.mobileCamera")}</Button>
            </section>
            <section className="flex flex-col gap-2">
              <SectionTitle>{t("table.chat")}</SectionTitle>
              <input disabled placeholder={t("table.chatDisabled")} aria-label={t("table.chat")}
                className="h-9 rounded-lg border border-white/10 bg-black/20 px-3 text-xs opacity-60" />
              <div className="flex gap-2">
                <Button size="sm" disabled title={t("table.voiceDisabled")}>{t("table.voice")}</Button>
                <Button size="sm" disabled title={t("table.emotesDisabled")}>{t("table.emotes")}</Button>
              </div>
              <p className="text-[11px] text-platinum/45">{t("table.voiceDisabled")} {t("table.emotesDisabled")}</p>
            </section>
            <section className="flex flex-col gap-2">
              <SectionTitle>{t("table.graphics")}</SectionTitle>
              <GraphicsSettings />
            </section>
            <section className="flex flex-col gap-2">
              <SectionTitle>{t("table.accessibility")}</SectionTitle>
              <AccessibilitySettings />
            </section>
            <Button variant="ghost" onClick={() => setRgOpen(true)}>{t("table.responsible")}</Button>
          </Panel>
        </aside>
      )}

      <div className="pointer-events-none absolute bottom-40 left-3 z-10 hidden sm:block sm:left-5">
        <TrackingStatusBadge />
      </div>

      <PairingModal open={pairOpen} onClose={() => setPairOpen(false)} />
      <Modal open={rgOpen} onClose={() => setRgOpen(false)} title={t("rg.title")} wide>
        <ResponsibleGamingPanel />
      </Modal>
      <Modal open={settingsOpen} onClose={() => setSettingsOpen(false)} title={t("nav.settings")}>
        <div className="flex flex-col gap-6">
          <GraphicsSettings />
          <AccessibilitySettings />
          <Button variant="ghost" onClick={() => { setSettingsOpen(false); setRgOpen(true); }}>{t("table.responsible")}</Button>
        </div>
      </Modal>
    </>
  );
}
