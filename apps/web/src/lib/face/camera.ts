import type { MessageKey } from "@/i18n";

export function isCameraSupported(): boolean {
  return typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia;
}

/** Request the front camera. Only call from an explicit user action. Video only — never audio. */
export async function openFrontCamera(): Promise<MediaStream> {
  return navigator.mediaDevices.getUserMedia({
    audio: false,
    video: {
      facingMode: "user",
      width: { ideal: 640 },
      height: { ideal: 480 },
      frameRate: { ideal: 30, max: 30 },
    },
  });
}

export function stopStream(stream: MediaStream | null | undefined): void {
  stream?.getTracks().forEach((t) => t.stop());
}

export function cameraErrorKey(err: unknown): MessageKey {
  const name = err instanceof DOMException || err instanceof Error ? err.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") return "camera.error.denied";
  if (name === "NotFoundError" || name === "OverconstrainedError") return "camera.error.notFound";
  if (name === "NotReadableError") return "camera.error.busy";
  if (!isCameraSupported()) return "camera.error.unsupported";
  return "camera.error.generic";
}
