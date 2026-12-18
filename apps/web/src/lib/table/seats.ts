export type SeatCount = 6 | 9;

export interface TableDims {
  /** Felt half-width (x) and half-depth (z) of the oval, meters. */
  rx: number;
  rz: number;
  height: number;
}

export function tableDims(maxSeats: SeatCount): TableDims {
  return maxSeats === 9 ? { rx: 1.6, rz: 0.92, height: 0.76 } : { rx: 1.3, rz: 0.78, height: 0.76 };
}

export interface SeatPose {
  index: number;
  /** Chair / avatar position on the floor. */
  x: number;
  z: number;
  /** Rotation about Y so the avatar's +Z forward faces the table center. */
  yaw: number;
  /** Where this seat's cards land on the felt. */
  cardX: number;
  cardZ: number;
  /** Where this seat's bet chips sit on the felt. */
  betX: number;
  betZ: number;
}

/**
 * Seats evenly distributed (by angle) around an oval table. Seat 0 is nearest
 * the default camera (+Z) — the local player is rotated into it.
 */
export function seatLayout(maxSeats: SeatCount, dims: TableDims = tableDims(maxSeats)): SeatPose[] {
  const seats: SeatPose[] = [];
  for (let i = 0; i < maxSeats; i++) {
    const a = Math.PI / 2 + (i * Math.PI * 2) / maxSeats;
    const cos = Math.cos(a);
    const sin = Math.sin(a);
    const x = (dims.rx + 0.5) * cos;
    const z = (dims.rz + 0.5) * sin;
    seats.push({
      index: i,
      x, z,
      yaw: Math.atan2(-x, -z),
      cardX: dims.rx * 0.62 * cos,
      cardZ: dims.rz * 0.62 * sin,
      betX: dims.rx * 0.78 * cos,
      betZ: dims.rz * 0.78 * sin,
    });
  }
  return seats;
}

/** Rotate server slots so the local player always sits at seat 0. */
export function seatForSlot(slot: number, mySlot: number | null, maxSeats: number): number {
  const base = mySlot ?? 0;
  return (((slot - base) % maxSeats) + maxSeats) % maxSeats;
}
