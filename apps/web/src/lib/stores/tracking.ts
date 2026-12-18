"use client";
import { TrackingStatus } from "@pokertop/shared";
import { create } from "zustand";
import type { MessageKey } from "@/i18n";

export type CameraState = "off" | "starting" | "on" | "error";

/** Coarse, low-frequency tracking status for the UI (never per-frame animation data). */
interface TrackingUiState {
  camera: CameraState;
  status: TrackingStatus;
  quality: number;
  calibrating: boolean;
  delegate: "GPU" | "CPU" | null;
  error: MessageKey | null;
  /** True while frames from the player's paired phone are arriving. */
  phoneActive: boolean;
}

export const useTracking = create<TrackingUiState>()(() => ({
  camera: "off",
  status: TrackingStatus.Off,
  quality: 0,
  calibrating: false,
  delegate: null,
  error: null,
  phoneActive: false,
}));
