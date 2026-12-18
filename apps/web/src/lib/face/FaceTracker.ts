import type { FaceLandmarker, FaceLandmarkerOptions } from "@mediapipe/tasks-vision";
import type { RawFaceSample } from "./pipeline";

/** Must match the installed @mediapipe/tasks-vision version (see package.json). */
export const MEDIAPIPE_VERSION = "1.4.0";
export const MEDIAPIPE_WASM_URL = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MEDIAPIPE_VERSION}/wasm`;
export const FACE_LANDMARKER_MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task";

type VideoWithRvfc = HTMLVideoElement & {
  requestVideoFrameCallback?: (cb: (now: number, meta: unknown) => void) => number;
  cancelVideoFrameCallback?: (handle: number) => void;
};

/**
 * Thin wrapper around MediaPipe FaceLandmarker running entirely on-device.
 * Frames never leave the browser — only derived coefficients are used.
 *
 * IMPORTANT: feed the *unmirrored* video element. Mirroring is a display-only CSS
 * transform; a mirrored bitmap would swap the model's Left/Right blendshapes.
 */
export class FaceTracker {
  private running = false;
  private rafHandle = 0;
  private rvfcHandle = 0;
  private lastTs = 0;
  private lastRun = 0;
  private video: VideoWithRvfc | null = null;

  private constructor(private readonly landmarker: FaceLandmarker, readonly delegate: "GPU" | "CPU") {}

  static async create(): Promise<FaceTracker> {
    // Loaded lazily so pages that never use the camera don't ship the vision bundle.
    const { FaceLandmarker, FilesetResolver } = await import("@mediapipe/tasks-vision");
    const fileset = await FilesetResolver.forVisionTasks(MEDIAPIPE_WASM_URL);
    const options = (delegate: "GPU" | "CPU"): FaceLandmarkerOptions => ({
      baseOptions: { modelAssetPath: FACE_LANDMARKER_MODEL_URL, delegate },
      runningMode: "VIDEO",
      numFaces: 1,
      outputFaceBlendshapes: true,
      outputFacialTransformationMatrixes: true,
    });
    try {
      return new FaceTracker(await FaceLandmarker.createFromOptions(fileset, options("GPU")), "GPU");
    } catch (gpuError) {
      console.warn("[face] GPU delegate unavailable, falling back to CPU", gpuError);
      return new FaceTracker(await FaceLandmarker.createFromOptions(fileset, options("CPU")), "CPU");
    }
  }

  /** Run detection on each new video frame, throttled to `hz`. */
  start(video: HTMLVideoElement, onSample: (s: RawFaceSample) => void, hz = 30): void {
    this.stop();
    this.running = true;
    this.video = video as VideoWithRvfc;
    const minInterval = 1000 / hz - 2;
    const v = this.video;

    const tick = () => {
      if (!this.running) return;
      const now = performance.now();
      if (now - this.lastRun >= minInterval && v.readyState >= 2 && v.videoWidth > 0) {
        this.lastRun = now;
        // detectForVideo requires strictly increasing timestamps.
        const ts = now > this.lastTs ? now : this.lastTs + 1;
        this.lastTs = ts;
        try {
          const res = this.landmarker.detectForVideo(v, ts);
          const cats = res.faceBlendshapes?.[0]?.categories ?? null;
          const m = res.facialTransformationMatrixes?.[0];
          onSample({ t: ts, categories: cats && cats.length ? cats : null, matrix: m && m.data.length >= 16 ? m.data : null });
        } catch (err) {
          console.warn("[face] detection failed for a frame", err);
        }
      }
      schedule();
    };
    const schedule = () => {
      if (!this.running) return;
      if (typeof v.requestVideoFrameCallback === "function") this.rvfcHandle = v.requestVideoFrameCallback(tick);
      else this.rafHandle = requestAnimationFrame(tick);
    };
    schedule();
  }

  stop(): void {
    this.running = false;
    if (this.rafHandle) cancelAnimationFrame(this.rafHandle);
    if (this.rvfcHandle && this.video?.cancelVideoFrameCallback) this.video.cancelVideoFrameCallback(this.rvfcHandle);
    this.rafHandle = 0;
    this.rvfcHandle = 0;
  }

  close(): void {
    this.stop();
    this.landmarker.close();
  }
}
