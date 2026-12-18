import { FaceTracker } from "./FaceTracker";
import { openFrontCamera, stopStream } from "./camera";
import { FacePipeline, type ProcessedFace, type TrackingSettings } from "./pipeline";

export type FaceListener = (face: ProcessedFace, now: number) => void;

/**
 * Camera + on-device face tracker + processing pipeline. Owns the MediaStream and
 * guarantees every track is stopped on `stop()`. Video stays local.
 */
export class TrackingSession {
  readonly video: HTMLVideoElement;
  readonly pipeline: FacePipeline;
  stream: MediaStream | null = null;
  private tracker: FaceTracker | null = null;
  private readonly listeners = new Set<FaceListener>();
  private stopped = false;

  constructor(settings: TrackingSettings) {
    this.pipeline = new FacePipeline(settings);
    this.video = document.createElement("video");
    this.video.playsInline = true;
    this.video.muted = true;
    this.video.autoplay = true;
  }

  get delegate(): "GPU" | "CPU" | null {
    return this.tracker?.delegate ?? null;
  }

  subscribe(fn: FaceListener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Must be triggered by an explicit user action (permission prompt). */
  async start(): Promise<void> {
    this.stopped = false;
    // Ask for the camera first so the permission prompt is tied to the click.
    const stream = await openFrontCamera();
    if (this.stopped) { stopStream(stream); return; }
    this.stream = stream;
    this.video.srcObject = stream;
    await this.video.play().catch(() => undefined);
    let tracker: FaceTracker;
    try {
      tracker = await FaceTracker.create();
    } catch (err) {
      this.stop();
      throw err;
    }
    if (this.stopped) { tracker.close(); return; }
    this.tracker = tracker;
    this.pipeline.reset();
    this.pipeline.calibrate(performance.now(), 1000);
    tracker.start(this.video, (sample) => {
      const face = this.pipeline.process(sample);
      for (const l of this.listeners) l(face, sample.t);
    });
  }

  recalibrate(): void {
    this.pipeline.calibrate(performance.now(), 1000);
  }

  stop(): void {
    this.stopped = true;
    this.tracker?.close();
    this.tracker = null;
    stopStream(this.stream);
    this.stream = null;
    this.video.srcObject = null;
  }
}
