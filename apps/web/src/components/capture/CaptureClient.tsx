"use client";
import { TrackingStatus } from "@pokertop/shared";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Brand } from "@/components/shell/Brand";
import { Button, Dot, Panel } from "@/components/ui/primitives";
import { type MessageKey, t } from "@/i18n";
import { realtimeUrl } from "@/lib/config";
import { cameraErrorKey } from "@/lib/face/camera";
import { DEFAULT_TRACKING_SETTINGS } from "@/lib/face/pipeline";
import { TrackingSession } from "@/lib/face/TrackingSession";
import { type ConnectionState, RealtimeClient } from "@/lib/realtime/RealtimeClient";

type Phase = "intro" | "starting" | "active" | "stopped" | "error";

interface Ui {
  status: TrackingStatus;
  quality: number;
  calibrating: boolean;
  frames: number;
}

/**
 * Phone-as-camera: tracks the face on-device and streams only animation
 * coefficients to the paired desktop session. No 3D engine is loaded here and
 * video never leaves the phone.
 */
export function CaptureClient({ token }: { token: string }) {
  const consentId = useId();
  const [consent, setConsent] = useState(false);
  const [phase, setPhase] = useState<Phase>("intro");
  const [error, setError] = useState<MessageKey | null>(null);
  const [conn, setConn] = useState<ConnectionState>("idle");
  const [linkFailed, setLinkFailed] = useState(false);
  const [ui, setUi] = useState<Ui>({ status: TrackingStatus.Off, quality: 0, calibrating: false, frames: 0 });
  const session = useRef<TrackingSession | null>(null);
  const client = useRef<RealtimeClient | null>(null);
  const wakeLock = useRef<{ release: () => Promise<void> } | null>(null);
  const video = useRef<HTMLVideoElement>(null);

  /** Releases camera, socket and wake lock without touching React state (safe in unmount cleanup). */
  const release = useCallback(() => {
    session.current?.stop();
    session.current = null;
    client.current?.close();
    client.current = null;
    void wakeLock.current?.release().catch(() => undefined);
    wakeLock.current = null;
    if (video.current) video.current.srcObject = null;
  }, []);

  const stop = useCallback((next: Phase = "stopped") => {
    release();
    setPhase(next);
  }, [release]);

  useEffect(() => release, [release]);

  // Closing or navigating away from the page stops the camera immediately.
  useEffect(() => {
    const onHide = () => stop();
    window.addEventListener("pagehide", onHide);
    return () => window.removeEventListener("pagehide", onHide);
  }, [stop]);

  const start = async () => {
    setError(null);
    setLinkFailed(false);
    setPhase("starting");
    const s = new TrackingSession(DEFAULT_TRACKING_SETTINGS);
    session.current = s;
    try {
      await s.start();
    } catch (err) {
      s.stop();
      session.current = null;
      const name = err instanceof Error ? err.name : "";
      setError(/NotAllowed|NotFound|NotReadable|Overconstrained|Security/.test(name) ? cameraErrorKey(err) : "camera.error.model");
      setPhase("error");
      return;
    }
    if (session.current !== s) return;
    if (video.current && s.stream) {
      video.current.srcObject = s.stream;
      void video.current.play().catch(() => undefined);
    }
    const c = new RealtimeClient(realtimeUrl(), { type: "pair", pairingToken: token }, {
      onState: (st) => {
        setConn(st);
        if (st === "failed") setLinkFailed(true);
      },
      onControl: (m) => {
        if (m.type === "error") setLinkFailed(true);
      },
    });
    client.current = c;
    c.connect();
    let last = 0;
    s.subscribe((face, ts) => {
      c.offerFrame(ts, face.blendshapes, face.head, face.status);
      if (ts - last > 250) {
        last = ts;
        setUi({ status: face.status, quality: face.quality, calibrating: face.calibrating, frames: c.framesSent });
      }
    });
    try {
      const nav = navigator as Navigator & { wakeLock?: { request: (t: "screen") => Promise<{ release: () => Promise<void> }> } };
      wakeLock.current = (await nav.wakeLock?.request("screen")) ?? null;
    } catch {
      /* optional */
    }
    setPhase("active");
  };

  const linked = conn === "ready";
  const statusText: MessageKey = linkFailed ? "capture.linkFailed" : linked ? "capture.linked" : "capture.connecting";

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col gap-5 px-4 py-6">
      <Brand />
      <h1 className="font-display text-2xl font-medium">{t("capture.title")}</h1>

      {(phase === "intro" || phase === "error" || phase === "stopped") && (
        <Panel className="flex flex-col gap-4 p-5 text-sm">
          <p className="text-platinum/85">{t("capture.intro")}</p>
          <ul className="flex list-disc flex-col gap-2 pl-5 text-platinum/70">
            <li>{t("capture.step1")}</li>
            <li>{t("capture.step2")}</li>
            <li>{t("capture.step3")}</li>
          </ul>
          <p className="text-xs text-platinum/50">{t("tracking.noInference")}</p>
          <label htmlFor={consentId} className="flex items-start gap-3 rounded-xl border border-white/10 bg-black/20 p-3">
            <input id={consentId} type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} className="mt-1 h-4 w-4 accent-[#c9a96e]" />
            <span>{t("capture.consent")}</span>
          </label>
          <Button variant="primary" size="lg" disabled={!consent} onClick={() => void start()}>
            {phase === "stopped" ? t("capture.restart") : t("capture.start")}
          </Button>
          {phase === "stopped" && <p role="status" className="text-xs text-platinum/60">{t("capture.stopped")}</p>}
          {error && <p role="alert" className="text-xs text-danger">{t(error)}</p>}
        </Panel>
      )}

      {phase === "starting" && <p role="status" className="text-sm text-platinum/70">{t("tracking.starting")}</p>}

      <div className={phase === "active" ? "flex flex-col gap-4" : "hidden"}>
        <div className="flex items-center justify-between rounded-xl border border-danger/40 bg-danger/10 px-4 py-3" role="status" aria-live="polite">
          <span className="flex items-center gap-2 font-medium text-danger">
            <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-danger" aria-hidden /> {t("capture.active")}
          </span>
          <Button variant="danger" size="sm" onClick={() => stop()}>{t("capture.stop")}</Button>
        </div>
        <Panel className="flex flex-col gap-3 p-4 text-sm">
          <p className={linkFailed ? "text-danger" : linked ? "text-[#7fd9b9]" : "text-platinum/70"} role="status">{t(statusText)}</p>
          {ui.calibrating && <p className="text-champagne">{t("capture.holdStill")}</p>}
          <div className="flex items-center gap-2 text-xs text-platinum/60">
            <Dot tone={ui.status === TrackingStatus.Tracking ? "on" : "warn"} />
            <span>{ui.status === TrackingStatus.Tracking ? t("tracking.tracking") : t("tracking.lost")}</span>
          </div>
          <div className="flex items-center gap-2 text-xs text-platinum/60">
            <span>{t("tracking.quality")}</span>
            <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/10" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(ui.quality * 100)} aria-label={t("tracking.quality")}>
              <span className="block h-full bg-champagne" style={{ width: `${Math.round(ui.quality * 100)}%` }} />
            </span>
          </div>
          <p className="font-mono text-[11px] text-platinum/45">{t("capture.frames", { count: ui.frames })}</p>
        </Panel>
        <figure className="mx-auto w-40">
          <video ref={video} muted playsInline className="aspect-[3/4] w-full rounded-xl border border-white/10 object-cover [transform:scaleX(-1)]" />
          <figcaption className="mt-1 text-center text-[10px] text-platinum/45">{t("capture.previewLabel")}</figcaption>
        </figure>
      </div>
    </main>
  );
}
