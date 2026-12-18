import { BLENDSHAPE_COUNT, OneEuroFilterBank, type OneEuroParams, TrackingStatus, blendshapesFromNamed, createBlendshapeVector } from "@pokertop/shared";
import { type Quat, clampQuatAngle, copyQuat, identityQuat, quatFromColumnMajorMatrix, slerpQuat } from "../math/quat";
import { NeutralCalibration, applyGainAndDeadZone } from "./calibration";

export interface TrackingSettings {
  /** Expression gain, 0.5–2. */
  sensitivity: number;
  /** 0 = raw/snappy, 1 = very smooth. */
  smoothing: number;
  /** 0–0.2 */
  deadZone: number;
}

export const DEFAULT_TRACKING_SETTINGS: TrackingSettings = { sensitivity: 1, smoothing: 0.5, deadZone: 0.04 };

/** What the detector produced for one video frame. */
export interface RawFaceSample {
  t: number;
  /** MediaPipe blendshape categories, or null when no face was found. */
  categories: Iterable<{ categoryName: string; score: number }> | null;
  /** Column-major 4×4 facial transformation matrix data, or null. */
  matrix: ArrayLike<number> | null;
}

export interface ProcessedFace {
  status: TrackingStatus;
  blendshapes: Float32Array;
  head: Quat;
  /** Rolling share of recent frames in which a face was found, 0..1. */
  quality: number;
  calibrating: boolean;
}

/** Map the 0..1 "smoothing" UI value onto One Euro parameters. */
export function oneEuroFromSmoothing(smoothing: number): OneEuroParams {
  const s = Math.min(Math.max(smoothing, 0), 1);
  return { minCutoff: 3.0 - 2.6 * s, beta: 0.9 - 0.7 * s, dCutoff: 1.0 };
}

/**
 * Frame-by-frame face processing: named blendshapes → dense vector → neutral
 * calibration → gain & dead zone → One Euro filtering; head matrix → quaternion
 * relative to neutral → slerp smoothing. Also tracks face presence: after
 * `lostAfterFrames` consecutive misses the status becomes Lost, and it recovers
 * on the next detection. Reproduces movement only — no inference of emotion or intent.
 */
export class FacePipeline {
  readonly calibration = new NeutralCalibration();
  private readonly raw = createBlendshapeVector();
  private readonly work = createBlendshapeVector();
  private readonly filters: OneEuroFilterBank;
  private readonly rawQuat: Quat = identityQuat();
  private readonly relQuat: Quat = identityQuat();
  private misses = 0;
  private hadFace = false;
  readonly result: ProcessedFace = {
    status: TrackingStatus.Off,
    blendshapes: createBlendshapeVector(),
    head: identityQuat(),
    quality: 0,
    calibrating: false,
  };

  constructor(public settings: TrackingSettings = DEFAULT_TRACKING_SETTINGS, public lostAfterFrames = 8) {
    this.filters = new OneEuroFilterBank(BLENDSHAPE_COUNT, oneEuroFromSmoothing(settings.smoothing));
  }

  updateSettings(s: TrackingSettings): void {
    this.settings = s;
    this.filters.setParams(oneEuroFromSmoothing(s.smoothing));
  }

  calibrate(now: number, durationMs = 1000): void {
    this.calibration.begin(now, durationMs);
  }

  process(sample: RawFaceSample): ProcessedFace {
    const r = this.result;
    const found = sample.categories !== null;
    r.quality += ((found ? 1 : 0) - r.quality) * 0.08;

    if (!found) {
      this.misses++;
      if (this.misses >= this.lostAfterFrames) {
        r.status = TrackingStatus.Lost;
        if (this.hadFace) {
          // Fresh filter state on recovery avoids a smeared transition from stale values.
          this.filters.reset();
          this.hadFace = false;
        }
      }
      r.calibrating = this.calibration.isCalibrating;
      return r;
    }

    this.misses = 0;
    this.hadFace = true;
    this.raw.fill(0);
    blendshapesFromNamed(sample.categories!, this.raw);
    if (sample.matrix) quatFromColumnMajorMatrix(sample.matrix, this.rawQuat);

    if (this.calibration.isCalibrating) {
      this.calibration.addSample(this.raw, sample.matrix ? this.rawQuat : null, sample.t);
    }

    this.calibration.apply(this.raw, this.work);
    applyGainAndDeadZone(this.work, this.settings.sensitivity, this.settings.deadZone);
    this.filters.apply(this.work, sample.t, r.blendshapes);

    if (sample.matrix) {
      this.calibration.applyHead(this.rawQuat, this.relQuat);
      clampQuatAngle(this.relQuat, (60 * Math.PI) / 180);
      const k = 0.25 + 0.65 * (1 - this.settings.smoothing);
      if (r.status !== TrackingStatus.Tracking) copyQuat(this.relQuat, r.head);
      else slerpQuat(r.head, this.relQuat, k, r.head);
    }
    r.status = TrackingStatus.Tracking;
    r.calibrating = this.calibration.isCalibrating;
    return r;
  }

  reset(): void {
    this.filters.reset();
    this.calibration.reset();
    this.misses = 0;
    this.hadFace = false;
    this.result.status = TrackingStatus.Off;
    this.result.quality = 0;
    this.result.blendshapes.fill(0);
    copyQuat([0, 0, 0, 1], this.result.head);
  }
}
