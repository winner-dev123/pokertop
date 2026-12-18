import * as THREE from "three";
import { type Posture, initialPosture } from "./posture";

/**
 * Runtime controller for the auto-rigged character skeleton (tools/asset-pipeline/src/rig-avatar.mjs).
 *
 * The rig's rest pose is the sculpted pose with identity joint rotations, so every bone can be driven
 * with "swing" rotations computed in model space: two-bone IK for arms and legs, an upright/leaning
 * torso, and the tracked head rotation split between neck and head. All maths runs in model space
 * (the GLB scene root), independent of where the avatar is placed in the world.
 */

const BONES = [
  "Hips", "Spine", "Spine1", "Spine2", "Neck", "Head",
  "LeftShoulder", "LeftArm", "LeftForeArm", "LeftHand", "RightShoulder", "RightArm", "RightForeArm", "RightHand",
  "LeftUpLeg", "LeftLeg", "LeftFoot", "RightUpLeg", "RightLeg", "RightFoot",
] as const;
type BoneName = (typeof BONES)[number];
type Side = "Left" | "Right";

export interface BodyTargets {
  /** Hips joint position (model space, metres). */
  hips: THREE.Vector3;
  /** Facing angle about +Y (0 = facing +Z). */
  yaw: number;
  /** Forward lean of the upper body (radians). */
  lean: number;
  /** 0 = keep the sculpted torso orientation, 1 = upright. */
  upright: number;
  /** Leg IK weight (0 = sculpted legs) and ankle targets. */
  legs: number;
  footL: THREE.Vector3;
  footR: THREE.Vector3;
  /** Arm IK weight (0 = sculpted arms) and wrist targets. */
  arms: number;
  handL: THREE.Vector3;
  handR: THREE.Vector3;
  /** 0 = hands continue the forearm, 1 = hands point along handDir (fingers over the rail, a knee, the lap). */
  handRest: number;
  /** Resting hand direction for the left hand (x mirrored for the right). */
  handDir: THREE.Vector3;
  /** Leg cross: +1 left over right, −1 right over left. */
  cross: number;
  /** Breathing phase 0..1. */
  breath: number;
}

export function createBodyTargets(): BodyTargets {
  return {
    hips: new THREE.Vector3(), yaw: 0, lean: 0, upright: 0, legs: 0, footL: new THREE.Vector3(), footR: new THREE.Vector3(),
    arms: 0, handL: new THREE.Vector3(), handR: new THREE.Vector3(), handRest: 0, handDir: new THREE.Vector3(...SEAT.handDir), cross: 0, breath: 0,
  };
}

const I = new THREE.Quaternion();
const UP = new THREE.Vector3(0, 1, 0);
const v1 = new THREE.Vector3(), v2 = new THREE.Vector3(), v3 = new THREE.Vector3(), v4 = new THREE.Vector3();
const q1 = new THREE.Quaternion(), q2 = new THREE.Quaternion(), q3 = new THREE.Quaternion();

/** Elbow/knee position for a two-bone chain from `a` reaching for `t`, bending towards `pole`. */
export function solveTwoBone(a: THREE.Vector3, t: THREE.Vector3, l1: number, l2: number, pole: THREE.Vector3, out: THREE.Vector3): THREE.Vector3 {
  const dir = v1.subVectors(t, a);
  let d = dir.length();
  if (d < 1e-6) return out.copy(a).addScaledVector(pole, l1);
  dir.divideScalar(d);
  d = Math.min(Math.max(d, Math.abs(l1 - l2) + 1e-4), l1 + l2 - 1e-4);
  const cosA = (l1 * l1 + d * d - l2 * l2) / (2 * l1 * d);
  const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));
  const perp = v2.copy(pole).addScaledVector(dir, -pole.dot(dir));
  if (perp.lengthSq() < 1e-10) perp.set(0, 0, 1).addScaledVector(dir, -dir.z);
  perp.normalize();
  return out.copy(a).addScaledVector(dir, l1 * cosA).addScaledVector(perp, l1 * sinA);
}

export class BodyRig {
  readonly bones: Record<BoneName, THREE.Object3D>;
  /** Rest offset of each bone from its parent joint (model space, identity rest rotations). */
  private readonly offset: Record<BoneName, THREE.Vector3>;
  readonly rest: Record<BoneName, THREE.Vector3>;
  /** Model-space joint rotations/positions computed by the last solve (FK). */
  private readonly rq = {} as Record<BoneName, THREE.Quaternion>;
  private readonly rp = {} as Record<BoneName, THREE.Vector3>;
  private readonly restSpine: THREE.Vector3;
  readonly len: { upperArm: number; foreArm: number; thigh: number; shin: number };
  /** Per-side lengths (MediaPipe joints aren't perfectly symmetric). */
  readonly sideLen: Record<Side, { upperArm: number; foreArm: number; thigh: number; shin: number }>;
  /**
   * Arms sculpted with the hand raised above the elbow (e.g. a hand resting on the cheek) keep that
   * gesture: on these single-surface characters the hand and fingers are fused to the face or hair, so
   * swinging the arm down would tear them away.
   */
  readonly keepsGesture: Record<Side, boolean>;

  private constructor(bones: Record<BoneName, THREE.Object3D>) {
    this.bones = bones;
    this.offset = {} as Record<BoneName, THREE.Vector3>;
    this.rest = {} as Record<BoneName, THREE.Vector3>;
    for (const n of BONES) {
      this.offset[n] = bones[n].position.clone();
      this.rq[n] = new THREE.Quaternion();
      this.rp[n] = new THREE.Vector3();
    }
    // Rest positions: identity rotations, so model position = sum of offsets up the chain.
    for (const n of BONES) {
      const p = new THREE.Vector3();
      let o: THREE.Object3D | null = bones[n];
      while (o && BONES.includes(o.name as BoneName)) { p.add(o.position); o = o.parent; }
      this.rest[n] = p;
    }
    this.restSpine = new THREE.Vector3().subVectors(this.rest.Neck, this.rest.Hips).normalize();
    const L = (a: BoneName, b: BoneName) => this.rest[a].distanceTo(this.rest[b]);
    this.sideLen = {} as Record<Side, { upperArm: number; foreArm: number; thigh: number; shin: number }>;
    for (const sd of ["Left", "Right"] as Side[]) {
      this.sideLen[sd] = { upperArm: L(`${sd}Arm`, `${sd}ForeArm`), foreArm: L(`${sd}ForeArm`, `${sd}Hand`), thigh: L(`${sd}UpLeg`, `${sd}Leg`), shin: L(`${sd}Leg`, `${sd}Foot`) };
    }
    this.keepsGesture = {
      Left: this.rest.LeftHand.y > this.rest.LeftForeArm.y + 0.05,
      Right: this.rest.RightHand.y > this.rest.RightForeArm.y + 0.05,
    };
    this.len = {
      upperArm: (L("LeftArm", "LeftForeArm") + L("RightArm", "RightForeArm")) / 2,
      foreArm: (L("LeftForeArm", "LeftHand") + L("RightForeArm", "RightHand")) / 2,
      thigh: (L("LeftUpLeg", "LeftLeg") + L("RightUpLeg", "RightLeg")) / 2,
      shin: (L("LeftLeg", "LeftFoot") + L("RightLeg", "RightFoot")) / 2,
    };
  }

  /** Finds the auto-rig skeleton in a loaded GLB scene (null for unrigged models). */
  static detect(root: THREE.Object3D): BodyRig | null {
    const found: Partial<Record<BoneName, THREE.Object3D>> = {};
    root.traverse((o) => {
      if ((BONES as readonly string[]).includes(o.name) && !found[o.name as BoneName]) found[o.name as BoneName] = o;
    });
    return BONES.every((n) => found[n]) ? new BodyRig(found as Record<BoneName, THREE.Object3D>) : null;
  }

  /** Restore the sculpted pose. */
  reset(): void {
    for (const n of BONES) { this.bones[n].quaternion.identity(); this.bones[n].position.copy(this.offset[n]); }
  }

  /** Sets a bone's local rotation and updates its model-space FK. */
  private setLocal(n: BoneName, parent: BoneName | null, local: THREE.Quaternion): void {
    this.bones[n].quaternion.copy(local);
    if (parent) {
      this.rq[n].multiplyQuaternions(this.rq[parent], local);
      this.rp[n].copy(this.offset[n]).applyQuaternion(this.rq[parent]).add(this.rp[parent]);
    } else {
      this.rq[n].copy(local);
      this.rp[n].copy(this.bones[n].position);
    }
  }

  /** Local rotation that swings bone `n` (child joint `child`) to point at `target`, blended by w. */
  private aim(n: BoneName, parent: BoneName, child: BoneName, target: THREE.Vector3, w: number, out: THREE.Quaternion): THREE.Quaternion {
    const pq = this.rq[parent];
    const pos = v3.copy(this.offset[n]).applyQuaternion(pq).add(this.rp[parent]);
    const cur = v4.copy(this.offset[child]).applyQuaternion(pq).normalize(); // direction with a local identity rotation
    const want = v1.subVectors(target, pos);
    if (want.lengthSq() < 1e-10 || w <= 0) return out.identity();
    want.normalize();
    q2.setFromUnitVectors(cur, want); // world swing
    // local = parent⁻¹ · swing · parent
    out.copy(pq).invert().multiply(q2).multiply(pq);
    return out.slerp(I, 1 - w);
  }

  /**
   * Applies a body pose plus the tracked head rotation ([x,y,z,w], split 35 % neck / 65 % head).
   * `targets === null` keeps the sculpted body and only turns the head.
   */
  apply(targets: BodyTargets | null, head: readonly number[]): void {
    const b = this.bones;
    if (!targets) {
      for (const n of BONES) if (n !== "Neck" && n !== "Head") { b[n].quaternion.identity(); b[n].position.copy(this.offset[n]); }
    } else {
      b.Hips.position.copy(targets.hips);
      // Hips: straighten the sculpted torso, lean forward, then face `yaw`.
      q1.setFromUnitVectors(this.restSpine, UP).slerp(I, 1 - targets.upright);
      q3.setFromAxisAngle(v1.set(1, 0, 0), targets.lean);
      q2.setFromAxisAngle(UP, targets.yaw).multiply(q3).multiply(q1);
      this.setLocal("Hips", null, q2);
      const br = (targets.breath - 0.5) * 0.012;
      this.setLocal("Spine", "Hips", q1.setFromAxisAngle(v1.set(1, 0, 0), -br));
      this.setLocal("Spine1", "Spine", q1.setFromAxisAngle(v1.set(1, 0, 0), -br));
      this.setLocal("Spine2", "Spine1", I);
      const yawQ = q3.setFromAxisAngle(UP, targets.yaw).clone();
      for (const side of ["Left", "Right"] as Side[]) {
        const s = side === "Left" ? 1 : -1;
        // Arms.
        this.setLocal(`${side}Shoulder`, "Spine2", I);
        const shoulder = this.rp[`${side}Shoulder`].clone().add(v1.copy(this.offset[`${side}Arm`]).applyQuaternion(this.rq[`${side}Shoulder`]));
        const hand = side === "Left" ? targets.handL : targets.handR;
        const elbowPole = v2.set(s * 0.7, -1, -0.45).applyQuaternion(yawQ).clone();
        const sl = this.sideLen[side];
        const armW = this.keepsGesture[side] ? 0 : targets.arms;
        const elbow = solveTwoBone(shoulder, hand, sl.upperArm, sl.foreArm, elbowPole, new THREE.Vector3());
        this.setLocal(`${side}Arm`, `${side}Shoulder`, this.aim(`${side}Arm`, `${side}Shoulder`, `${side}ForeArm`, elbow, armW, q1));
        this.setLocal(`${side}ForeArm`, `${side}Arm`, this.aim(`${side}ForeArm`, `${side}Arm`, `${side}Hand`, hand, armW, q1));
        // Hand: swing from the forearm direction to the resting direction (fingers over the rail).
        const handDir = v2.set(-s * targets.handDir.x, targets.handDir.y, targets.handDir.z).normalize().applyQuaternion(yawQ);
        const fq = this.rq[`${side}ForeArm`];
        const cur = v1.copy(this.offset[`${side}Hand`]).normalize().applyQuaternion(fq);
        q2.setFromUnitVectors(cur, handDir);
        q1.copy(fq).invert().multiply(q2).multiply(fq).slerp(I, 1 - Math.min(armW, targets.handRest));
        this.setLocal(`${side}Hand`, `${side}ForeArm`, q1);
        // Legs.
        const hip = this.rp.Hips.clone().add(v1.copy(this.offset[`${side}UpLeg`]).applyQuaternion(this.rq.Hips));
        let foot = side === "Left" ? targets.footL : targets.footR;
        let kneePole = v2.set(s * 0.15, 0.1, 1).applyQuaternion(yawQ).clone();
        // A crossing leg rests its thigh on the other knee (rising ~17°, angled across) with the shin
        // hanging just in front of the other shin; the foot lifts on the way over.
        const cw = Math.max(0, s * targets.cross);
        if (cw > 0) {
          const knee = v1.set(-s * 0.2, 0.29, 0.94).normalize().applyQuaternion(yawQ).multiplyScalar(sl.thigh).add(hip);
          const crossed = v4.set(-s * 0.25, -0.93, 0.25).normalize().applyQuaternion(yawQ).multiplyScalar(sl.shin).add(knee);
          crossed.y += 0.12 * 4 * cw * (1 - cw);
          foot = foot.clone().lerp(crossed, cw);
          kneePole.lerp(knee.sub(hip).normalize(), cw);
        }
        const knee = solveTwoBone(hip, foot, sl.thigh, sl.shin, kneePole, new THREE.Vector3());
        this.setLocal(`${side}UpLeg`, "Hips", this.aim(`${side}UpLeg`, "Hips", `${side}Leg`, knee, targets.legs, q1));
        this.setLocal(`${side}Leg`, `${side}UpLeg`, this.aim(`${side}Leg`, `${side}UpLeg`, `${side}Foot`, foot, targets.legs, q1));
        // Feet flat and facing `yaw`: local = parent⁻¹ · yaw.
        q1.copy(this.rq[`${side}Leg`]).invert().multiply(yawQ).slerp(I, 1 - targets.legs);
        this.setLocal(`${side}Foot`, `${side}Leg`, q1);
      }
    }
    // Head tracking on top of whatever the body does. A leaning body would tip the face down to the
    // felt (and out of the light), so the neck takes back most of the lean.
    q1.set(head[0]!, head[1]!, head[2]!, head[3]!);
    b.Neck.quaternion.copy(I).slerp(q1, 0.35);
    if (targets) b.Neck.quaternion.premultiply(q2.setFromAxisAngle(v1.set(1, 0, 0), -NECK_COUNTER_LEAN * targets.lean));
    b.Head.quaternion.copy(I).slerp(q1, 0.65);
  }
}

// -------------------------------------------------------------------------------------------------
// Choreography: walk in beside the chair, turn to the table, sit down, rest the hands on the table.

const ease = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
const clamp01 = (t: number) => Math.max(0, Math.min(1, t));

/** Share of the body's forward lean the neck counter-rotates, keeping faces up towards the table. */
const NECK_COUNTER_LEAN = 0.7;

/**
 * Chair/table layout around an avatar's origin (the chair position, facing +Z towards the table).
 * The table's padded rail (TableObjects: a 7.5 cm tube 6 cm outside the felt, top at 0.845 m) is
 * ~0.44–0.47 m in front of the chair, so wrists rest on top of it and the hands angle down over its
 * inner edge towards the felt (handDir is for the left hand; x is mirrored for the right).
 */
export const SEAT = {
  hipsY: 0.57,
  hipsZ: -0.05,
  standZ: 0.33,
  startX: 0.95,
  handY: 0.885,
  handZ: 0.47,
  handX: 0.2,
  handDir: [0.25, -0.6, 0.76],
  lean: 0.2,
} as const;

const SETTLED = initialPosture();

/** Hand rest spots (left hand; x mirrored for the right) and their finger directions, seated. */
const HAND_SPOTS = {
  table: { dir: SEAT.handDir },
  knees: { dir: [0.1, -0.8, 0.6] },
  lap: { dir: [0.6, -0.35, 0.72] },
} as const;

/** Chair slides back this far (metres) when its player stands up. */
export const CHAIR_PUSHBACK = 0.32;

/**
 * Targets for a settled player from the posture director: seated variations, crossed legs and
 * standing up (the chair slides back first, see CHAIR_PUSHBACK).
 */
function postureTargets(rig: BodyRig, p: Posture, breath: number, footY: number, out: BodyTargets): void {
  const r = rig.rest, thigh = rig.len.thigh;
  const standHipsY = r.Hips.y - 0.01;
  const s = ease(p.stand);
  const breathY = 0.004 * Math.sin(breath * Math.PI * 2);
  out.yaw = 0;
  out.arms = 1;
  out.legs = 1;
  out.cross = p.cross * (1 - s);
  const hipsZ = SEAT.hipsZ + p.slide;
  // Seated hands: a weighted mix of the rest spots, arcing up over the rail when moving to/from it.
  const crossAbs = Math.abs(p.cross);
  const lapY = SEAT.hipsY + 0.1 + 0.05 * crossAbs;
  const hx = SEAT.handX * p.table + 0.13 * p.knees + 0.075 * p.lap;
  const hy = SEAT.handY * p.table + (SEAT.hipsY + 0.12) * p.knees + lapY * p.lap + 0.16 * 4 * p.table * (1 - p.table);
  const hz = SEAT.handZ * p.table + (hipsZ + thigh * 0.8) * p.knees + (hipsZ + thigh * 0.5) * p.lap;
  out.handDir.set(0, 0, 0);
  for (const [spot, w] of [["table", p.table], ["knees", p.knees], ["lap", p.lap]] as const) {
    const d = HAND_SPOTS[spot].dir;
    out.handDir.x += d[0] * w; out.handDir.y += d[1] * w; out.handDir.z += d[2] * w;
  }
  out.handL.set(hx, hy, hz);
  out.handR.set(-hx, hy, hz);
  // Seated feet (a crossing leg is placed by BodyRig.apply from `cross`; the other foot moves in a little).
  const footZ = hipsZ + thigh * 0.93;
  out.footL.set(0.11 - 0.03 * Math.max(0, -p.cross), footY, footZ);
  out.footR.set(-(0.11 - 0.03 * Math.max(0, p.cross)), footY, footZ);
  out.hips.set(0, SEAT.hipsY + breathY, hipsZ);
  out.lean = p.lean;
  out.handRest = 1 - s;
  if (s <= 0) return;
  // Standing: in front of the pushed-back chair, a fist raised when cheering.
  const standZ = 0.1;
  out.hips.set(0, SEAT.hipsY + breathY + (standHipsY - SEAT.hipsY) * s, hipsZ + (standZ - hipsZ) * s);
  out.lean = p.lean * (1 - s) + 0.03 * s + 0.35 * Math.sin(Math.PI * s);
  out.footL.lerp(v1.set(0.1, footY, standZ - 0.02), s);
  out.footR.lerp(v1.set(-0.1, footY, standZ - 0.02), s);
  out.handL.lerp(v1.set(0.2, standHipsY - 0.1, standZ + 0.05), s);
  const fist = v2.set(r.RightArm.x - 0.03, r.RightArm.y + 0.42, standZ + 0.16);
  out.handR.lerp(v1.set(-0.2, standHipsY - 0.1, standZ + 0.05).lerp(fist, p.cheer), s);
}

export const ENTRANCE = { fade: 0.45, walkEnd: 1.55, turnEnd: 2.0, sitEnd: 3.25, armsEnd: 3.9 } as const;

/**
 * Body targets at time `t` (seconds since the avatar appeared). After ENTRANCE.armsEnd the avatar is
 * seated. Returns the opacity for the fade-in.
 */
export function seatingPose(rig: BodyRig, t: number, breath: number, out: BodyTargets, posture: Posture = SETTLED): number {
  const r = rig.rest;
  const standHipsY = r.Hips.y - 0.01;
  // Ankle height in a flat stance (a sculpted stride may have one heel raised).
  const footY = Math.min(0.13, Math.max(0.065, Math.min(r.LeftFoot.y, r.RightFoot.y)));
  const stepW = 0.09;
  out.upright = 1;
  out.breath = breath;
  out.legs = 1;
  out.cross = 0;
  out.handDir.set(...SEAT.handDir);
  const seatedHands = () => {
    out.handL.set(SEAT.handX, SEAT.handY, SEAT.handZ);
    out.handR.set(-SEAT.handX, SEAT.handY, SEAT.handZ);
  };
  const seatedFeet = () => {
    const z = SEAT.hipsZ + rig.len.thigh * 0.93;
    out.footL.set(0.11, footY, z);
    out.footR.set(-0.11, footY, z);
  };
  if (t >= ENTRANCE.armsEnd) {
    postureTargets(rig, posture, breath, footY, out);
    return 1;
  }
  const relaxed = (x: number, z: number, yaw: number, swing: number) => {
    // Hands hanging by the thighs, slightly swinging.
    const c = Math.cos(yaw), s = Math.sin(yaw);
    for (const [side, hand] of [[1, out.handL], [-1, out.handR]] as const) {
      const lx = side * 0.2, lz = side * swing;
      hand.set(x + lx * c + lz * s, standHipsY - 0.1, z - lx * s + lz * c);
    }
  };
  if (t < ENTRANCE.walkEnd) {
    // Walk from the side of the chair (+X) to the spot in front of it, facing -X.
    const u = clamp01(t / ENTRANCE.walkEnd);
    const dist = SEAT.startX;
    const s = dist * (u < 0.15 ? (u / 0.15) ** 2 * 0.075 / 1 : u > 0.85 ? 1 - ((1 - u) / 0.15) ** 2 * 0.075 : 0.075 + (u - 0.15) / 0.7 * 0.85);
    const x = SEAT.startX - s;
    const stride = 0.56;
    const foot = (offset: number) => {
      const c = (s + offset) / stride, i = Math.floor(c), f = c - i;
      const sw = Math.min(f * 2, 1);
      return { along: i * stride + stride * ease(sw) - offset - stride / 4, lift: 0.07 * Math.sin(Math.PI * sw) * (sw < 1 ? 1 : 0) };
    };
    const fl = foot(0), fr = foot(stride / 2);
    const settle = ease((u - 0.8) / 0.2); // feet come together at the end
    out.footL.set(SEAT.startX - Math.min(fl.along, dist) * (1 - settle) - dist * settle, footY + fl.lift * (1 - settle), SEAT.standZ + stepW - 0.02);
    out.footR.set(SEAT.startX - Math.min(fr.along, dist) * (1 - settle) - dist * settle, footY + fr.lift * (1 - settle), SEAT.standZ - stepW - 0.02);
    // Facing -X the body's left is +Z; the turn then swings the left foot round to +X.
    const bob = 0.012 * Math.abs(Math.cos((s / stride) * Math.PI * 2));
    out.hips.set(x, standHipsY - 0.02 + bob, SEAT.standZ);
    out.yaw = -Math.PI / 2;
    out.lean = 0.05;
    out.arms = 0.85;
    out.handRest = 0;
    relaxed(x, SEAT.standZ, out.yaw, 0.07 * Math.sin((s / stride) * Math.PI * 2));
    return ease(t / ENTRANCE.fade);
  }
  if (t < ENTRANCE.turnEnd) {
    const u = ease((t - ENTRANCE.walkEnd) / (ENTRANCE.turnEnd - ENTRANCE.walkEnd));
    out.yaw = -Math.PI / 2 * (1 - u);
    out.hips.set(0, standHipsY - 0.02, SEAT.standZ);
    out.lean = 0.05;
    out.arms = 0.85;
    out.handRest = 0;
    const c = Math.cos(out.yaw), sn = Math.sin(out.yaw);
    // Feet pivot around the stand point.
    out.footL.set(stepW * c, footY + 0.03 * Math.sin(Math.PI * u), SEAT.standZ - stepW * sn - 0.02);
    out.footR.set(-stepW * c, footY + 0.03 * Math.sin(Math.PI * clamp01(u * 1.3 - 0.3)), SEAT.standZ + stepW * sn - 0.02);
    relaxed(0, SEAT.standZ, out.yaw, 0);
    return 1;
  }
  // Sit down: hips travel back and down onto the seat while the body leans forward, then hands go to the table.
  const u = clamp01((t - ENTRANCE.turnEnd) / (ENTRANCE.sitEnd - ENTRANCE.turnEnd));
  const down = ease(clamp01(u * 1.15 - 0.05));
  const back = ease(clamp01(u * 1.25));
  out.yaw = 0;
  out.hips.set(0, standHipsY - 0.02 + (SEAT.hipsY - standHipsY + 0.02) * down, SEAT.standZ + (SEAT.hipsZ - SEAT.standZ) * back);
  out.lean = 0.05 + 0.5 * Math.sin(Math.PI * Math.min(u, 1)) * (1 - u * 0.4) + SEAT.lean * ease(u);
  const stand = { l: new THREE.Vector3(stepW, footY, SEAT.standZ - 0.02), r: new THREE.Vector3(-stepW, footY, SEAT.standZ - 0.02) };
  seatedFeet();
  out.footL.lerpVectors(stand.l, out.footL, ease(u));
  out.footR.lerpVectors(stand.r, out.footR, ease(u));
  const a = clamp01((t - ENTRANCE.sitEnd + 0.35) / (ENTRANCE.armsEnd - ENTRANCE.sitEnd + 0.35));
  relaxed(out.hips.x, out.hips.z, 0, 0);
  const hl = out.handL.clone(), hr = out.handR.clone();
  seatedHands();
  out.handL.lerpVectors(hl, out.handL, ease(a));
  out.handR.lerpVectors(hr, out.handR, ease(a));
  out.arms = 0.85 + 0.15 * ease(a);
  out.handRest = ease(a);
  return 1;
}
