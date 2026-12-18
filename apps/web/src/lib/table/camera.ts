import type { SeatPose, TableDims } from "./seats";

export type CameraMode = "cinematic" | "first" | "third" | "overhead" | "focus";
export const CAMERA_MODES: readonly CameraMode[] = ["cinematic", "first", "third", "overhead", "focus"];

export type Vec3 = [number, number, number];

export interface CameraShot {
  position: Vec3;
  target: Vec3;
  fov: number;
}

/** Eye height of a seated avatar (see ProceduralAvatar seated proportions). */
export const SEATED_EYE_Y = 1.22;

/**
 * Where the camera should be for each mode. `mySeat` is the local player's seat
 * (always 0 after slot rotation); `focusSeat` is the clicked player's seat.
 */
export function cameraShot(mode: CameraMode, seats: readonly SeatPose[], dims: TableDims, mySeat = 0, focusSeat: number | null = null): CameraShot {
  const me = seats[mySeat] ?? seats[0]!;
  const tableY = dims.height;
  switch (mode) {
    case "first": {
      // Slightly in front of the seated eye position so the own head never clips.
      const k = 0.92;
      return { position: [me.x * k, SEATED_EYE_Y, me.z * k], target: [0, tableY + 0.05, 0], fov: 55 };
    }
    case "third": {
      const len = Math.hypot(me.x, me.z) || 1;
      const out = [me.x / len, me.z / len];
      return { position: [me.x + out[0]! * 1.15, 1.85, me.z + out[1]! * 1.15], target: [0, tableY + 0.1, 0], fov: 50 };
    }
    case "overhead":
      return { position: [0, 3.2 + dims.rx * 1.4, 0.35], target: [0, tableY, 0], fov: 45 };
    case "focus": {
      const s = focusSeat !== null ? seats[focusSeat] : undefined;
      if (!s) return cameraShot("cinematic", seats, dims, mySeat);
      const len = Math.hypot(s.x, s.z) || 1;
      const inward: [number, number] = [-s.x / len, -s.z / len];
      const head: Vec3 = [s.x, SEATED_EYE_Y - 0.02, s.z];
      // Stand off toward the table center, a little higher than eye level.
      return { position: [head[0] + inward[0] * 1.25, head[1] + 0.12, head[2] + inward[1] * 1.25], target: head, fov: 35 };
    }
    case "cinematic":
    default: {
      // Behind the local player's seat (seat 0 = the classic front view), looking across the table.
      const len = Math.hypot(me.x, me.z) || 1;
      const dx = me.x / len, dz = me.z / len;
      const r = Math.hypot(dims.rx * dx, dims.rz * dz) + 2.95;
      return { position: [dx * r, 2.95, dz * r], target: [-dx * 0.3, tableY, -dz * 0.3], fov: 42 };
    }
  }
}
