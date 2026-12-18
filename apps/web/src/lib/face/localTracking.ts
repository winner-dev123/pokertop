"use client";
import { TrackingStatus } from "@pokertop/shared";
import { AvatarDriver } from "../avatar/driver";
import { useSettings } from "../stores/settings";
import { useTracking } from "../stores/tracking";
import { TrackingSession, type FaceListener } from "./TrackingSession";
import { cameraErrorKey } from "./camera";

/**
 * App-wide local player tracking. One camera session is shared by the lobby,
 * studio and table so navigating between them doesn't re-prompt or restart.
 */
export const localDriver = new AvatarDriver();

let session: TrackingSession | null = null;
const listeners = new Set<FaceListener>();
let lastUiPush = 0;

/** Subscribe to processed local face results (used by the realtime sender). */
export function onLocalFace(fn: FaceListener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function getLocalStream(): MediaStream | null {
  return session?.stream ?? null;
}

export function isLocalCameraOn(): boolean {
  return session !== null;
}

/** Start the camera + tracker. Call only from an explicit user gesture. */
export async function enableLocalCamera(): Promise<void> {
  if (session) return;
  const s = new TrackingSession(useSettings.getState().tracking);
  session = s;
  useTracking.setState({ camera: "starting", error: null, status: TrackingStatus.Off });
  s.subscribe((face, t) => {
    localDriver.setLocal(face.blendshapes, face.head, face.status, t);
    for (const l of listeners) l(face, t);
    const ui = useTracking.getState();
    // Status changes go out immediately; quality is refreshed at ≤4 Hz.
    if (ui.status !== face.status || ui.calibrating !== face.calibrating || t - lastUiPush > 250) {
      lastUiPush = t;
      useTracking.setState({ status: face.status, calibrating: face.calibrating, quality: Math.round(face.quality * 20) / 20 });
    }
  });
  try {
    await s.start();
    if (session !== s) return; // disabled while starting
    useTracking.setState({ camera: "on", delegate: s.delegate });
  } catch (err) {
    s.stop();
    if (session === s) session = null;
    localDriver.setOff();
    const isCameraError = err instanceof DOMException || (err instanceof Error && /NotAllowed|NotFound|NotReadable|Overconstrained|Security/.test(err.name));
    useTracking.setState({ camera: "error", error: isCameraError ? cameraErrorKey(err) : "camera.error.model", status: TrackingStatus.Off });
  }
}

export function disableLocalCamera(): void {
  const s = session;
  session = null;
  s?.stop();
  localDriver.setOff();
  const now = performance.now();
  for (const l of listeners) l({ status: TrackingStatus.Off, blendshapes: new Float32Array(52), head: [0, 0, 0, 1], quality: 0, calibrating: false }, now);
  useTracking.setState({ camera: "off", status: TrackingStatus.Off, quality: 0, calibrating: false, delegate: null });
}

export function recalibrateLocal(): void {
  session?.recalibrate();
}

if (typeof window !== "undefined") {
  useSettings.subscribe((s, prev) => {
    if (s.tracking !== prev.tracking) session?.pipeline.updateSettings(s.tracking);
  });
  // Never leave the camera running after the page goes away.
  window.addEventListener("pagehide", () => disableLocalCamera());
}
