/**
 * PokerTop Avatar Animation Protocol (PAAP) — binary frame codec.
 *
 * This channel carries *presentation-only* data (face + head pose). It is
 * deliberately separate from poker gameplay: the server never lets these frames
 * touch authoritative game or wallet state.
 *
 * Frame layout v1 (little-endian, 81 bytes):
 *   0   u8    protocol version
 *   1   u8    flags (bit0 = eye direction present)
 *   2   u16   player slot (IGNORED from clients; stamped by the server from the
 *             authenticated connection before fan-out)
 *   4   u32   sequence number (wraps)
 *   8   f64   sender timestamp, ms (performance.timeOrigin-based epoch ms)
 *   16  u8    tracking status
 *   17  u8    animation state
 *   18  i16×4 head rotation quaternion x,y,z,w (×32767)
 *   26  i8×2  eye yaw, pitch in [-1,1] (×127)
 *   28  u8    blendshape count N (52 in v1)
 *   29  u8×N  blendshape coefficients quantized to [0,255]
 */
import { BLENDSHAPE_COUNT, type BlendshapeVector, clamp01, createBlendshapeVector } from "./blendshapes.js";

export const ANIMATION_PROTOCOL_VERSION = 1;
export const ANIMATION_HEADER_BYTES = 29;
export const ANIMATION_FRAME_BYTES = ANIMATION_HEADER_BYTES + BLENDSHAPE_COUNT;
export const PLAYER_SLOT_OFFSET = 2;

export enum TrackingStatus {
  Off = 0,
  Tracking = 1,
  Lost = 2,
  /** Player disabled sharing or policy forbids it — receivers use procedural idle. */
  Standardized = 3,
}

export enum AnimationState {
  Idle = 0,
  Talking = 1,
  Away = 2,
}

export interface AnimationFrame {
  version: number;
  playerSlot: number;
  seq: number;
  timestamp: number;
  tracking: TrackingStatus;
  state: AnimationState;
  /** Unit quaternion [x, y, z, w]. */
  headRotation: [number, number, number, number];
  /** Normalized gaze [yaw, pitch] in [-1,1], or null if not supplied. */
  eye: [number, number] | null;
  blendshapes: BlendshapeVector;
}

const Q = 32767;

export function encodeAnimationFrame(f: AnimationFrame, out?: Uint8Array): Uint8Array {
  const buf = out ?? new Uint8Array(ANIMATION_FRAME_BYTES);
  if (buf.byteLength < ANIMATION_FRAME_BYTES) throw new RangeError("output buffer too small");
  const dv = new DataView(buf.buffer, buf.byteOffset, ANIMATION_FRAME_BYTES);
  dv.setUint8(0, ANIMATION_PROTOCOL_VERSION);
  dv.setUint8(1, f.eye ? 1 : 0);
  dv.setUint16(2, f.playerSlot & 0xffff, true);
  dv.setUint32(4, f.seq >>> 0, true);
  dv.setFloat64(8, f.timestamp, true);
  dv.setUint8(16, f.tracking);
  dv.setUint8(17, f.state);
  const q = normalizeQuat(f.headRotation);
  for (let i = 0; i < 4; i++) dv.setInt16(18 + i * 2, Math.round(q[i]! * Q), true);
  dv.setInt8(26, f.eye ? Math.round(clampSigned(f.eye[0]) * 127) : 0);
  dv.setInt8(27, f.eye ? Math.round(clampSigned(f.eye[1]) * 127) : 0);
  dv.setUint8(28, BLENDSHAPE_COUNT);
  for (let i = 0; i < BLENDSHAPE_COUNT; i++) {
    buf[ANIMATION_HEADER_BYTES + i] = Math.round(clamp01(f.blendshapes[i] ?? 0) * 255);
  }
  return buf;
}

export class AnimationDecodeError extends Error {}

/** Validates structure strictly; throws AnimationDecodeError on any malformed input. */
export function decodeAnimationFrame(data: ArrayBufferView | ArrayBuffer): AnimationFrame {
  const bytes = data instanceof ArrayBuffer
    ? new Uint8Array(data)
    : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (bytes.byteLength !== ANIMATION_FRAME_BYTES) throw new AnimationDecodeError("bad frame length");
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = dv.getUint8(0);
  if (version !== ANIMATION_PROTOCOL_VERSION) throw new AnimationDecodeError("unsupported version");
  const flags = dv.getUint8(1);
  const tracking = dv.getUint8(16);
  const state = dv.getUint8(17);
  if (tracking > TrackingStatus.Standardized) throw new AnimationDecodeError("bad tracking status");
  if (state > AnimationState.Away) throw new AnimationDecodeError("bad animation state");
  if (dv.getUint8(28) !== BLENDSHAPE_COUNT) throw new AnimationDecodeError("bad blendshape count");
  const timestamp = dv.getFloat64(8, true);
  if (!Number.isFinite(timestamp)) throw new AnimationDecodeError("bad timestamp");
  const rawQ: [number, number, number, number] = [0, 0, 0, 0];
  for (let i = 0; i < 4; i++) rawQ[i] = dv.getInt16(18 + i * 2, true) / Q;
  const blendshapes = createBlendshapeVector();
  for (let i = 0; i < BLENDSHAPE_COUNT; i++) blendshapes[i] = bytes[ANIMATION_HEADER_BYTES + i]! / 255;
  return {
    version,
    playerSlot: dv.getUint16(2, true),
    seq: dv.getUint32(4, true),
    timestamp,
    tracking,
    state,
    headRotation: normalizeQuat(rawQ),
    eye: flags & 1 ? [dv.getInt8(26) / 127, dv.getInt8(27) / 127] : null,
    blendshapes,
  };
}

/** Server-side: overwrite the slot field in place with the authenticated sender's slot. */
export function stampPlayerSlot(frame: Uint8Array, slot: number): void {
  new DataView(frame.buffer, frame.byteOffset, frame.byteLength).setUint16(PLAYER_SLOT_OFFSET, slot & 0xffff, true);
}

/** Server-side cheap read of the sequence number without full decode. */
export function peekSeq(frame: Uint8Array): number {
  return new DataView(frame.buffer, frame.byteOffset, frame.byteLength).getUint32(4, true);
}

/**
 * Serial-number arithmetic (RFC 1982 style) so sequence numbers can wrap at 2^32.
 * Returns true if `a` is newer than `b`.
 */
export function isSeqNewer(a: number, b: number): boolean {
  const diff = (a - b) >>> 0;
  return diff !== 0 && diff < 0x80000000;
}

function normalizeQuat(q: readonly number[]): [number, number, number, number] {
  const [x = 0, y = 0, z = 0, w = 1] = q;
  const len = Math.hypot(x, y, z, w);
  if (!Number.isFinite(len) || len < 1e-6) return [0, 0, 0, 1];
  return [x / len, y / len, z / len, w / len];
}

function clampSigned(v: number): number {
  return v < -1 ? -1 : v > 1 ? 1 : Number.isFinite(v) ? v : 0;
}

// ---------------------------------------------------------------------------
// JSON control messages on the same socket (text frames)
// ---------------------------------------------------------------------------

export type ClientControlMessage =
  | { type: "auth"; token: string }
  | { type: "pair"; pairingToken: string }
  | { type: "join"; roomId: string }
  | { type: "leave" }
  | { type: "sharing"; enabled: boolean };

export interface RosterMember {
  slot: number;
  playerId: string;
  nick: string;
  sharing: boolean;
}

export type ServerControlMessage =
  | { type: "welcome"; playerId: string; role: "player" | "capture-device" }
  | { type: "joined"; roomId: string; slot: number; facialTrackingAllowed: boolean }
  | { type: "roster"; roomId: string; members: RosterMember[] }
  /** The play-chip table in this room changed; fetch the new view over HTTP (views are per-viewer). */
  | { type: "table"; roomId: string; version: number }
  | { type: "error"; code: string; message: string };
