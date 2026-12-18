"use client";
import { TrackingStatus } from "@pokertop/shared";
import { useEffect, useRef } from "react";
import { Badge, Button, Dot, Slider, Toggle } from "@/components/ui/primitives";
import { type MessageKey, t } from "@/i18n";
import { disableLocalCamera, enableLocalCamera, getLocalStream, recalibrateLocal } from "@/lib/face/localTracking";
import { useSettings } from "@/lib/stores/settings";
import { useTracking } from "@/lib/stores/tracking";

export function trackingLabel(s: { camera: string; status: TrackingStatus; calibrating: boolean; phoneActive: boolean }): { key: MessageKey; tone: "on" | "off" | "warn" | "error" } {
  if (s.camera === "error") return { key: "tracking.error", tone: "error" };
  if (s.camera === "starting") return { key: "tracking.starting", tone: "warn" };
  if (s.camera === "on") {
    if (s.calibrating) return { key: "tracking.calibrating", tone: "warn" };
    if (s.status === TrackingStatus.Lost) return { key: "tracking.lost", tone: "warn" };
    return { key: "tracking.tracking", tone: "on" };
  }
  if (s.phoneActive) return { key: "tracking.phone", tone: "on" };
  return { key: "tracking.off", tone: "off" };
}

export function TrackingStatusBadge() {
  const s = useTracking();
  const { key, tone } = trackingLabel(s);
  return (
    <span className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-black/30 px-3 py-1 text-xs" role="status" aria-live="polite">
      <Dot tone={tone} />
      <span className="text-platinum/55">{t("tracking.status")}:</span>
      <span>{t(key)}</span>
    </span>
  );
}

/** Small local-only, mirrored preview of the camera. */
export function CameraPreview({ className }: { className?: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  const camera = useTracking((s) => s.camera);
  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    v.srcObject = camera === "on" ? getLocalStream() : null;
    if (camera === "on") void v.play().catch(() => undefined);
  }, [camera]);
  if (camera !== "on") return null;
  return (
    <video ref={ref} muted playsInline aria-label={t("capture.previewLabel")}
      className={`aspect-[4/3] w-full rounded-xl border border-white/10 object-cover [transform:scaleX(-1)] ${className ?? ""}`} />
  );
}

/** Camera on/off, calibration and tuning. Permission is only requested on click. */
export function TrackingControls({ showSharing = false, sharingAllowed = true }: { showSharing?: boolean; sharingAllowed?: boolean }) {
  const s = useTracking();
  const settings = useSettings();
  const on = s.camera === "on" || s.camera === "starting";
  return (
    <div className="flex flex-col gap-4 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <TrackingStatusBadge />
        {s.delegate && <Badge>{s.delegate}</Badge>}
      </div>
      <div className="flex flex-wrap gap-2">
        {on ? (
          <Button onClick={disableLocalCamera}>{t("tracking.disable")}</Button>
        ) : (
          <Button variant="primary" onClick={() => void enableLocalCamera()}>{t("tracking.enable")}</Button>
        )}
        <Button variant="ghost" disabled={s.camera !== "on"} onClick={recalibrateLocal}>{t("tracking.recalibrate")}</Button>
      </div>
      {s.error && <p role="alert" className="text-xs text-danger">{t(s.error)}</p>}
      <CameraPreview />
      {s.camera === "on" && (
        <div className="flex items-center gap-2 text-xs text-platinum/60">
          <span>{t("tracking.quality")}</span>
          <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/10">
            <span className="block h-full bg-champagne transition-all" style={{ width: `${Math.round(s.quality * 100)}%` }} />
          </span>
        </div>
      )}
      <Slider label={t("tracking.sensitivity")} min={0.5} max={2} step={0.05} value={settings.tracking.sensitivity}
        onChange={(v) => settings.setTracking({ sensitivity: v })} format={(v) => `${v.toFixed(2)}×`} />
      <Slider label={t("tracking.smoothing")} min={0} max={1} step={0.05} value={settings.tracking.smoothing}
        onChange={(v) => settings.setTracking({ smoothing: v })} />
      <Slider label={t("tracking.deadZone")} min={0} max={0.2} step={0.01} value={settings.tracking.deadZone}
        onChange={(v) => settings.setTracking({ deadZone: v })} />
      {showSharing && (
        <Toggle label={t("tracking.sharing")} checked={settings.sharingEnabled && sharingAllowed} disabled={!sharingAllowed}
          onChange={settings.setSharing} hint={sharingAllowed ? t("tracking.sharingHint") : t("tracking.sharingBlocked")} />
      )}
      <p className="text-xs text-platinum/50">{t("tracking.privacy")}</p>
      <p className="text-xs text-platinum/50">{t("tracking.noInference")}</p>
    </div>
  );
}
