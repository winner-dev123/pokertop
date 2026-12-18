"use client";
import { type AvatarConfig, BLENDSHAPE_INDEX as I } from "@pokertop/shared";
import { useFrame } from "@react-three/fiber";
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import type { AvatarAnimator } from "@/lib/avatar/animator";
import { mulberry32 } from "@/lib/rng";
import {
  HEAD_DEPTH, TORSO_DEPTH, acquireAvatarGeometries, createScalpGeometry, headRadiusAt, headSurfaceZ, releaseAvatarGeometries,
} from "./geometry";

export type AvatarPose = "standing" | "seated";

export interface ProceduralAvatarProps {
  config: AvatarConfig;
  animator: AvatarAnimator;
  pose?: AvatarPose;
  detail?: "low" | "high";
  hideHead?: boolean;
}

const IDENTITY = new THREE.Quaternion();
const tmpQ = new THREE.Quaternion();
const sz = headSurfaceZ;

function mix(a: string, b: string, t: number): string {
  return "#" + new THREE.Color(a).lerp(new THREE.Color(b), t).getHexString();
}

interface Materials {
  skin: THREE.MeshPhysicalMaterial;
  lip: THREE.MeshStandardMaterial;
  eyeWhite: THREE.MeshStandardMaterial;
  iris: THREE.MeshStandardMaterial;
  pupil: THREE.MeshStandardMaterial;
  hair: THREE.MeshStandardMaterial;
  brow: THREE.MeshStandardMaterial;
  stubble: THREE.MeshStandardMaterial;
  freckle: THREE.MeshStandardMaterial;
  primary: THREE.MeshStandardMaterial;
  secondary: THREE.MeshStandardMaterial;
  pants: THREE.MeshStandardMaterial;
  shoe: THREE.MeshStandardMaterial;
  mouth: THREE.MeshStandardMaterial;
  teeth: THREE.MeshStandardMaterial;
  gold: THREE.MeshStandardMaterial;
  metal: THREE.MeshStandardMaterial;
  lens: THREE.MeshStandardMaterial;
  tie: THREE.MeshStandardMaterial;
}

function createMaterials(): Materials {
  const std = (color: string, roughness: number, metalness = 0, extra: THREE.MeshStandardMaterialParameters = {}) =>
    new THREE.MeshStandardMaterial({ color, roughness, metalness, ...extra });
  return {
    skin: new THREE.MeshPhysicalMaterial({ color: "#c68e6a", roughness: 0.58, sheen: 0.35, sheenRoughness: 0.6, sheenColor: new THREE.Color("#ffd2bd") }),
    lip: std("#a8645a", 0.45),
    eyeWhite: std("#f2efe8", 0.2),
    iris: std("#4a3426", 0.25),
    pupil: std("#040404", 0.15),
    hair: std("#2b1d14", 0.8, 0, { side: THREE.DoubleSide }),
    brow: std("#2b1d14", 0.9),
    stubble: std("#2b1d14", 1, 0, { transparent: true, opacity: 0.38, depthWrite: false }),
    freckle: std("#7a4a32", 0.8),
    primary: std("#171d26", 0.7),
    secondary: std("#e9edf2", 0.6),
    pants: std("#1a1f28", 0.75),
    shoe: std("#0f1115", 0.35, 0.1),
    mouth: std("#2a0c0e", 0.9),
    teeth: std("#ece8de", 0.3),
    gold: std("#c9a96e", 0.28, 1),
    metal: std("#1c2027", 0.35, 0.85),
    lens: std("#0b0e13", 0.05, 0.4, { transparent: true, opacity: 0.88 }),
    tie: std("#2b3240", 0.5),
  };
}

const DRESSY = new Set(["formal-suit", "business-casual", "premium", "evening"]);

function applyConfigToMaterials(m: Materials, c: AvatarConfig): void {
  m.skin.color.set(c.skinTone);
  m.lip.color.set(mix(c.skinTone, "#93453f", 0.5));
  m.freckle.color.set(mix(c.skinTone, "#5a3220", 0.55));
  m.iris.color.set(c.eyeColor);
  m.hair.color.set(c.hairColor);
  m.brow.color.set(mix(c.hairColor, "#000000", 0.15));
  m.stubble.color.set(c.hairColor);
  m.primary.color.set(c.outfitPrimary);
  m.secondary.color.set(c.outfitSecondary);
  const evening = c.outfit === "evening";
  m.primary.roughness = evening ? 0.32 : c.outfit === "sportswear" ? 0.5 : 0.72;
  m.primary.metalness = evening ? 0.15 : 0;
  m.pants.color.set(
    DRESSY.has(c.outfit) ? mix(c.outfitPrimary, "#000000", 0.15)
      : c.outfit === "sportswear" ? c.outfitPrimary
      : c.outfit === "hoodie" ? "#2a2f38" : "#26344a",
  );
  m.tie.color.set(mix(c.outfitPrimary, "#7a1f2b", 0.55));
}

/** Rig-safe mappings of the [-1, 1] config sliders. */
function proportions(c: AvatarConfig) {
  const f = c.face;
  const b = c.body;
  return {
    height: 1 + 0.06 * b.height,
    shoulder: 1 + 0.1 * b.shoulderWidth,
    build: 1 + 0.14 * b.build,
    jaw: 1 + 0.16 * f.jawWidth,
    headWidth: 1 + 0.04 * Math.min(f.jawWidth, 0),
    chin: f.chin,
    cheek: f.cheekbones,
    forehead: f.foreheadHeight,
    noseW: 1 + 0.2 * f.noseWidth,
    noseL: 1 + 0.18 * f.noseLength,
    eye: 1 + 0.12 * f.eyeSize,
    eyeTilt: 0.12 * f.eyeTilt,
    brow: 0.006 * f.browHeight,
    lips: 1 + 0.28 * f.lipFullness,
  };
}

const HAIR_SPECS: Record<string, { thickness: number; front: number; back: number } | null> = {
  buzz: { thickness: 0.025, front: 0.085, back: -0.055 },
  short: { thickness: 0.06, front: 0.082, back: -0.06 },
  "side-part": { thickness: 0.075, front: 0.08, back: -0.065 },
  curly: { thickness: 0.08, front: 0.08, back: -0.06 },
  long: { thickness: 0.06, front: 0.08, back: -0.09 },
  bun: { thickness: 0.04, front: 0.082, back: -0.055 },
  bald: null,
};

/**
 * Stylized human built from primitives — the default until licensed digital-human
 * GLBs exist. All motion is applied imperatively in useFrame from the animator.
 */
export function ProceduralAvatar({ config, animator, pose = "standing", detail = "high", hideHead = false }: ProceduralAvatarProps) {
  const g = useMemo(() => acquireAvatarGeometries(), []);
  useEffect(() => () => releaseAvatarGeometries(), []);
  const m = useMemo(createMaterials, []);
  useEffect(() => () => Object.values(m).forEach((mat) => (mat as THREE.Material).dispose()), [m]);
  useLayoutEffect(() => applyConfigToMaterials(m, config), [m, config]);

  const p = proportions(config);
  const seated = pose === "seated";
  const hairSpec = HAIR_SPECS[config.hairstyle] ?? null;
  const fh = p.forehead;
  const scalp = useMemo(
    () => (hairSpec ? createScalpGeometry(hairSpec.thickness, hairSpec.front + 0.012 * fh, hairSpec.back) : null),
    [hairSpec, fh],
  );
  useEffect(() => () => scalp?.dispose(), [scalp]);

  // --- animated parts -------------------------------------------------------
  const chest = useRef<THREE.Group>(null);
  const neck = useRef<THREE.Group>(null);
  const head = useRef<THREE.Group>(null);
  const jaw = useRef<THREE.Group>(null);
  const eyeL = useRef<THREE.Group>(null);
  const eyeR = useRef<THREE.Group>(null);
  const lidUL = useRef<THREE.Mesh>(null);
  const lidUR = useRef<THREE.Mesh>(null);
  const lidLL = useRef<THREE.Mesh>(null);
  const lidLR = useRef<THREE.Mesh>(null);
  const browL = useRef<THREE.Mesh>(null);
  const browR = useRef<THREE.Mesh>(null);
  const cheekL = useRef<THREE.Mesh>(null);
  const cheekR = useRef<THREE.Mesh>(null);
  const mouth = useRef<THREE.Group>(null);
  const mouthHole = useRef<THREE.Mesh>(null);
  const upperL = useRef<THREE.Group>(null);
  const upperR = useRef<THREE.Group>(null);
  const lowerL = useRef<THREE.Group>(null);
  const lowerR = useRef<THREE.Group>(null);
  const upperLip = useRef<THREE.Group>(null);
  const lowerLip = useRef<THREE.Group>(null);
  const noseWings = useRef<THREE.Group>(null);
  const armL = useRef<THREE.Group>(null);
  const armR = useRef<THREE.Group>(null);

  const browBaseY = 0.036 + p.brow;
  const armBase = seated ? { x: -0.55, zl: -0.14, elbow: -1.05 } : { x: 0.02, zl: 0.09, elbow: -0.16 };

  useFrame((_, dt) => {
    animator.update(dt, performance.now());
    const b = animator.bs;
    tmpQ.set(animator.headQuat[0], animator.headQuat[1], animator.headQuat[2], animator.headQuat[3]);
    neck.current?.quaternion.slerpQuaternions(IDENTITY, tmpQ, 0.35);
    head.current?.quaternion.slerpQuaternions(IDENTITY, tmpQ, 0.65);

    const br = animator.breath;
    chest.current?.scale.set(1 + 0.012 * br, 1 + 0.005 * br, 1 + 0.028 * br);
    if (armL.current && armR.current) {
      armL.current.position.y = 0.445 + 0.004 * br;
      armR.current.position.y = 0.445 + 0.004 * br;
      armL.current.rotation.z = armBase.zl + (seated ? 0 : 0.012 * br);
      armR.current.rotation.z = -armBase.zl - (seated ? 0 : 0.012 * br);
    }

    // Eyes: gaze from tracked eyeLook* shapes plus idle glances.
    const yaw = ((b[I.eyeLookOutLeft]! - b[I.eyeLookInLeft]!) + (b[I.eyeLookInRight]! - b[I.eyeLookOutRight]!)) * 0.5 * 0.55 + animator.eyeYaw;
    const pitch = ((b[I.eyeLookDownLeft]! + b[I.eyeLookDownRight]!) - (b[I.eyeLookUpLeft]! + b[I.eyeLookUpRight]!)) * 0.5 * 0.4 + animator.eyePitch;
    eyeL.current?.rotation.set(pitch, yaw, 0);
    eyeR.current?.rotation.set(pitch, yaw, 0);

    const lid = (blink: number, squint: number, wide: number) => Math.min(1, Math.max(0, blink + 0.3 * squint - 0.45 * wide));
    const cl = lid(b[I.eyeBlinkLeft]!, b[I.eyeSquintLeft]!, b[I.eyeWideLeft]!);
    const cr = lid(b[I.eyeBlinkRight]!, b[I.eyeSquintRight]!, b[I.eyeWideRight]!);
    const upperOpen = -0.38 - 0.4 * b[I.eyeWideLeft]!;
    if (lidUL.current) lidUL.current.rotation.x = upperOpen + (1.52 - upperOpen) * cl;
    if (lidUR.current) { const o = -0.38 - 0.4 * b[I.eyeWideRight]!; lidUR.current.rotation.x = o + (1.52 - o) * cr; }
    if (lidLL.current) lidLL.current.rotation.x = 0.42 - 0.35 * b[I.eyeSquintLeft]! - 0.2 * b[I.cheekSquintLeft]!;
    if (lidLR.current) lidLR.current.rotation.x = 0.42 - 0.35 * b[I.eyeSquintRight]! - 0.2 * b[I.cheekSquintRight]!;

    // Brows (left = avatar's +x side).
    const inner = b[I.browInnerUp]!;
    if (browL.current) {
      browL.current.position.y = browBaseY + 0.0065 * (inner * 0.6 + b[I.browOuterUpLeft]! * 0.4) - 0.005 * b[I.browDownLeft]!;
      browL.current.rotation.z = 0.06 + 0.22 * b[I.browOuterUpLeft]! - 0.22 * inner + 0.18 * b[I.browDownLeft]!;
    }
    if (browR.current) {
      browR.current.position.y = browBaseY + 0.0065 * (inner * 0.6 + b[I.browOuterUpRight]! * 0.4) - 0.005 * b[I.browDownRight]!;
      browR.current.rotation.z = -(0.06 + 0.22 * b[I.browOuterUpRight]! - 0.22 * inner + 0.18 * b[I.browDownRight]!);
    }

    // Cheeks.
    const smileL = b[I.mouthSmileLeft]!, smileR = b[I.mouthSmileRight]!;
    const puff = 1 + 0.45 * b[I.cheekPuff]!;
    if (cheekL.current) {
      cheekL.current.scale.set(0.02 * (1 + 0.1 * p.cheek) * puff, 0.016, 0.016 * puff);
      cheekL.current.position.y = -0.02 + 0.004 * (b[I.cheekSquintLeft]! + smileL * 0.6);
    }
    if (cheekR.current) {
      cheekR.current.scale.set(0.02 * (1 + 0.1 * p.cheek) * puff, 0.016, 0.016 * puff);
      cheekR.current.position.y = -0.02 + 0.004 * (b[I.cheekSquintRight]! + smileR * 0.6);
    }
    if (noseWings.current) noseWings.current.position.y = 0.002 * (b[I.noseSneerLeft]! + b[I.noseSneerRight]!);

    // Jaw & mouth.
    const jawOpen = b[I.jawOpen]!;
    if (jaw.current) {
      jaw.current.rotation.x = 0.27 * jawOpen;
      jaw.current.rotation.y = 0.08 * (b[I.jawLeft]! - b[I.jawRight]!);
      jaw.current.position.z = 0.004 * b[I.jawForward]!;
    }
    const pucker = Math.max(b[I.mouthPucker]!, b[I.mouthFunnel]!);
    const stretch = (b[I.mouthStretchLeft]! + b[I.mouthStretchRight]!) * 0.5;
    const smile = (smileL + smileR) * 0.5;
    const widthScale = 1 + 0.18 * stretch + 0.12 * smile - 0.32 * pucker;
    if (mouth.current) {
      mouth.current.position.x = 0.006 * (b[I.mouthLeft]! - b[I.mouthRight]!);
      mouth.current.position.z = 0.006 * pucker;
    }
    const press = 1 - 0.35 * (b[I.mouthPressLeft]! + b[I.mouthPressRight]!) * 0.5;
    if (upperLip.current) {
      upperLip.current.scale.set(widthScale, press * (1 - 0.4 * b[I.mouthRollUpper]!), press);
      upperLip.current.position.y = -0.0435 + 0.003 * (b[I.mouthUpperUpLeft]! + b[I.mouthUpperUpRight]!) * 0.5;
    }
    if (lowerLip.current) {
      lowerLip.current.scale.set(widthScale, press * (1 - 0.45 * b[I.mouthRollLower]!), press);
      lowerLip.current.position.y = -0.0235 - 0.003 * (b[I.mouthLowerDownLeft]! + b[I.mouthLowerDownRight]!) * 0.5;
      lowerLip.current.position.z = 0.078 + 0.006 * pucker;
    }
    const frownL = b[I.mouthFrownLeft]!, frownR = b[I.mouthFrownRight]!;
    if (upperL.current) upperL.current.rotation.z = 0.32 * smileL - 0.2 * frownL;
    if (upperR.current) upperR.current.rotation.z = -(0.32 * smileR - 0.2 * frownR);
    if (lowerL.current) lowerL.current.rotation.z = 0.26 * smileL - 0.24 * frownL;
    if (lowerR.current) lowerR.current.rotation.z = -(0.26 * smileR - 0.24 * frownR);
    if (mouthHole.current) {
      const lift = (b[I.mouthUpperUpLeft]! + b[I.mouthUpperUpRight]! + b[I.mouthLowerDownLeft]! + b[I.mouthLowerDownRight]!) * 0.25;
      mouthHole.current.scale.set(0.02 * widthScale, 0.0012 + 0.021 * jawOpen + 0.005 * lift, 1);
      mouthHole.current.position.y = -0.0488 - 0.0085 * jawOpen;
    }
  });

  // --- freckles (instanced) -------------------------------------------------
  const frecklesRef = useRef<THREE.InstancedMesh>(null);
  const freckleCount = detail === "high" ? Math.round(config.freckles * 46) : 0;
  useLayoutEffect(() => {
    const mesh = frecklesRef.current;
    if (!mesh) return;
    const rand = mulberry32(1234);
    const o = new THREE.Object3D();
    for (let i = 0; i < freckleCount; i++) {
      const side = i % 2 ? 1 : -1;
      const nose = i % 7 === 0;
      const x = nose ? (rand() - 0.5) * 0.02 : side * (0.014 + rand() * 0.04);
      const y = nose ? -0.004 - rand() * 0.012 : -0.032 + rand() * 0.03;
      const z = sz(x, y) + (nose ? 0.012 : 0.0006);
      o.position.set(x, y, z);
      o.lookAt(x * 3, y, z * 3);
      const s = 0.0007 + rand() * 0.0007;
      o.scale.set(s, s, s);
      o.updateMatrix();
      mesh.setMatrixAt(i, o.matrix);
    }
    mesh.count = freckleCount;
    mesh.instanceMatrix.needsUpdate = true;
  }, [freckleCount]);

  // --- curls (instanced) ----------------------------------------------------
  const curlsRef = useRef<THREE.InstancedMesh>(null);
  const curly = config.hairstyle === "curly";
  useLayoutEffect(() => {
    const mesh = curlsRef.current;
    if (!mesh || !curly) return;
    const rand = mulberry32(99);
    const o = new THREE.Object3D();
    let n = 0;
    for (let i = 0; i < 64 && n < 48; i++) {
      const theta = rand() * 1.35;
      const phi = rand() * Math.PI * 2;
      const dir = new THREE.Vector3(Math.sin(theta) * Math.sin(phi), Math.cos(theta), Math.sin(theta) * Math.cos(phi));
      if (dir.z > 0.55 && dir.y < 0.75) continue; // keep the forehead clear
      const y = 0.008 + dir.y * 0.128;
      const r = headRadiusAt(Math.min(y, 0.12)) + 0.012;
      o.position.set(dir.x * r * 1.05, y + 0.006, dir.z * r * HEAD_DEPTH);
      const s = 0.016 + rand() * 0.008;
      o.scale.set(s, s, s);
      o.updateMatrix();
      mesh.setMatrixAt(n++, o.matrix);
    }
    mesh.count = n;
    mesh.instanceMatrix.needsUpdate = true;
  }, [curly]);

  const acc = new Set(config.accessories);
  const hipY = seated ? 0.47 : 0.93;
  const torsoScale: [number, number, number] = [
    p.shoulder * p.build * (config.outfit === "streetwear" ? 1.06 : 1),
    1,
    TORSO_DEPTH * p.build * (config.outfit === "streetwear" ? 1.06 : 1),
  ];
  const chestZ = 0.112 * p.build;
  const armX = 0.195 * p.shoulder * Math.sqrt(p.build);
  const longSleeves = config.outfit !== "casual";
  const eyeY = 0.012;
  const eyeZ = sz(0.032, eyeY) - 0.0095;
  const lipZ = sz(0, -0.048) - 0.002;

  const arm = (side: 1 | -1) => (
    <group ref={side === 1 ? armL : armR} position={[side * armX, 0.445, 0]} rotation={[armBase.x, 0, side * armBase.zl]}>
      <mesh geometry={g.capsule} material={m.primary} position={[0, -0.145, 0]} scale={[0.047 * p.build, 0.2, 0.047 * p.build]} castShadow />
      {config.outfit === "sportswear" && (
        <mesh geometry={g.box} material={m.secondary} position={[side * 0.046 * p.build, -0.14, 0]} scale={[0.004, 0.26, 0.012]} />
      )}
      <group position={[0, -0.29, 0]} rotation={[armBase.elbow, 0, 0]}>
        <mesh geometry={g.capsule} material={longSleeves ? m.primary : m.skin} position={[0, -0.125, 0]} scale={[0.038 * p.build, 0.18, 0.038 * p.build]} castShadow />
        {side === 1 && acc.has("watch") && (
          <group position={[0, -0.215, 0]}>
            <mesh geometry={g.torus} material={m.metal} rotation={[Math.PI / 2, 0, 0]} scale={[0.036, 0.036, 0.05]} />
            <mesh geometry={g.cylinder} material={m.gold} position={[0.038, 0, 0]} rotation={[0, 0, Math.PI / 2]} scale={[0.014, 0.006, 0.014]} />
          </group>
        )}
        <group position={[0, -0.27, 0]} rotation={[seated ? 0.25 : 0, 0, 0]}>
          <mesh geometry={g.sphere} material={m.skin} position={[0, -0.045, 0.005]} scale={[0.04, 0.072, 0.02]} castShadow />
          <mesh geometry={g.sphere} material={m.skin} position={[side * -0.03, -0.03, 0.018]} rotation={[0, 0, side * 0.5]} scale={[0.011, 0.03, 0.011]} />
        </group>
      </group>
    </group>
  );

  const leg = (side: 1 | -1) => (
    <group position={[side * 0.088 * p.build, 0, 0]} rotation={[seated ? -Math.PI / 2 : 0, 0, seated ? 0 : side * 0.02]}>
      <mesh geometry={g.capsule} material={m.pants} position={[0, -0.22, 0]} scale={[0.07 * p.build, 0.3, 0.075 * p.build]} castShadow />
      <group position={[0, -0.44, 0]} rotation={[seated ? Math.PI / 2 : 0, 0, 0]}>
        <mesh geometry={g.capsule} material={m.pants} position={[0, -0.22, 0]} scale={[0.052 * p.build, 0.33, 0.055 * p.build]} castShadow />
        <mesh geometry={g.box} material={m.shoe} position={[0, -0.455, 0.045]} scale={[0.095, 0.065, 0.26]} castShadow />
      </group>
    </group>
  );

  return (
    <group scale={p.height}>
      <group position={[0, hipY, 0]}>
        {leg(1)}
        {leg(-1)}
        <group ref={chest}>
          <mesh geometry={g.torso} material={m.primary} scale={torsoScale} castShadow receiveShadow />
          {/* Outfit details */}
          {(config.outfit === "formal-suit" || config.outfit === "business-casual" || config.outfit === "streetwear" || config.outfit === "premium") && (
            <mesh geometry={g.triangle} material={config.outfit === "premium" ? m.primary : m.secondary} position={[0, 0.43, chestZ * 0.98]} rotation={[-0.25, 0, 0]} scale={[0.11, 0.2, 1]} />
          )}
          {config.outfit === "evening" && (
            <>
              <mesh geometry={g.triangle} material={m.skin} position={[0, 0.455, chestZ * 0.93]} rotation={[-0.3, 0, 0]} scale={[0.08, 0.13, 1]} />
              <mesh geometry={g.cylinder} material={m.secondary} position={[0, 0.16, 0]} scale={[0.162 * torsoScale[0], 0.03, 0.162 * torsoScale[2]]} />
            </>
          )}
          {config.outfit === "formal-suit" && (
            <>
              <mesh geometry={g.box} material={m.tie} position={[0, 0.41, chestZ + 0.006]} rotation={[-0.14, 0, 0]} scale={[0.024, 0.18, 0.006]} />
              <mesh geometry={g.box} material={m.primary} position={[0.046, 0.43, chestZ + 0.002]} rotation={[-0.2, 0, 0.38]} scale={[0.03, 0.17, 0.006]} />
              <mesh geometry={g.box} material={m.primary} position={[-0.046, 0.43, chestZ + 0.002]} rotation={[-0.2, 0, -0.38]} scale={[0.03, 0.17, 0.006]} />
            </>
          )}
          {config.outfit === "premium" && (
            <>
              <mesh geometry={g.cylinder} material={m.secondary} position={[0, 0.56, 0.004]} scale={[0.058 * p.build, 0.07, 0.058 * p.build]} />
              <mesh geometry={g.triangle} material={m.secondary} position={[0, 0.43, chestZ * 0.99]} rotation={[-0.25, 0, 0]} scale={[0.07, 0.17, 1]} />
              <mesh geometry={g.box} material={m.gold} position={[0.1, 0.38, chestZ * 0.93]} rotation={[0, 0.5, 0]} scale={[0.03, 0.012, 0.004]} />
            </>
          )}
          {config.outfit === "hoodie" && (
            <>
              <mesh geometry={g.sphere} material={m.primary} position={[0, 0.52, -0.07]} scale={[0.13, 0.07, 0.09]} />
              <mesh geometry={g.cylinder} material={m.secondary} position={[0.026, 0.45, chestZ * 0.95]} scale={[0.003, 0.09, 0.003]} />
              <mesh geometry={g.cylinder} material={m.secondary} position={[-0.026, 0.45, chestZ * 0.95]} scale={[0.003, 0.09, 0.003]} />
              <mesh geometry={g.box} material={m.primary} position={[0, 0.14, 0.094 * p.build]} scale={[0.2, 0.08, 0.012]} />
            </>
          )}
          {config.outfit === "sportswear" && (
            <mesh geometry={g.box} material={m.secondary} position={[0, 0.3, 0.1 * p.build]} rotation={[-0.06, 0, 0]} scale={[0.008, 0.42, 0.006]} />
          )}
          {config.outfit === "casual" && (
            <mesh geometry={g.torus} material={m.secondary} position={[0, 0.528, 0.004]} rotation={[Math.PI / 2, 0, 0]} scale={[0.06, 0.05, 0.08]} />
          )}
          {arm(1)}
          {arm(-1)}

          <group ref={neck} position={[0, 0.53, 0.005]}>
            <mesh geometry={g.cylinder} material={m.skin} position={[0, 0.035, -0.004]} scale={[0.044 * Math.cbrt(p.build), 0.1, 0.047 * Math.cbrt(p.build)]} castShadow />
            {acc.has("necklace") && (
              <mesh geometry={g.torus} material={m.gold} position={[0, 0.005, 0.012]} rotation={[Math.PI / 2 - 0.3, 0, 0]} scale={[0.062, 0.062, 0.05]} />
            )}
            <group ref={head} position={[0, 0.07, 0.008]} visible={!hideHead}>
              {/* Everything below is in head-center space (HC). */}
              <group position={[0, 0.115, 0]}>
                <mesh geometry={g.head} material={m.skin} scale={[p.headWidth, 1 + 0.025 * fh, HEAD_DEPTH]} castShadow />
                {/* Lower-face mass sets the jawline width. */}
                <mesh geometry={g.sphere} material={m.skin} position={[0, -0.065, 0.012]} scale={[0.066 * p.jaw, 0.05, 0.075]} />
                {/* Ears */}
                {([1, -1] as const).map((s) => (
                  <group key={s}>
                    <mesh geometry={g.sphere} material={m.skin} position={[s * 0.084 * p.headWidth, -0.004, -0.006]} rotation={[0, s * -0.3, 0]} scale={[0.011, 0.028, 0.019]} />
                    {acc.has("earrings") && <mesh geometry={g.sphereLow} material={m.gold} position={[s * 0.087, -0.034, -0.002]} scale={0.0045} />}
                  </group>
                ))}
                {/* Cheeks */}
                <mesh ref={cheekL} geometry={g.sphere} material={m.skin} position={[0.044 + 0.004 * p.cheek, -0.02, sz(0.044, -0.02) - 0.0145]} scale={[0.02, 0.016, 0.016]} />
                <mesh ref={cheekR} geometry={g.sphere} material={m.skin} position={[-0.044 - 0.004 * p.cheek, -0.02, sz(0.044, -0.02) - 0.0145]} scale={[0.02, 0.016, 0.016]} />
                {/* Eyes */}
                {([1, -1] as const).map((s) => (
                  <group key={s} position={[s * 0.032, eyeY, eyeZ]} rotation={[0, 0, s * p.eyeTilt]} scale={p.eye}>
                    <group ref={s === 1 ? eyeL : eyeR}>
                      <mesh geometry={g.sphere} material={m.eyeWhite} scale={0.0125} />
                      <mesh geometry={g.disc} material={m.iris} position={[0, 0, 0.0119]} scale={0.0071} />
                      <mesh geometry={g.disc} material={m.pupil} position={[0, 0, 0.0121]} scale={0.003} />
                    </group>
                    <mesh ref={s === 1 ? lidUL : lidUR} geometry={g.hemiTop} material={m.skin} scale={0.0137} rotation={[-0.38, 0, 0]} />
                    <mesh ref={s === 1 ? lidLL : lidLR} geometry={g.hemiBottom} material={m.skin} scale={0.0134} rotation={[0.42, 0, 0]} />
                  </group>
                ))}
                {/* Brows */}
                <mesh ref={browL} geometry={g.box} material={m.brow} position={[0.034, browBaseY, sz(0.034, 0.036) + 0.001]} rotation={[0, 0.3, 0.06]} scale={[0.028, 0.0042, 0.005]} />
                <mesh ref={browR} geometry={g.box} material={m.brow} position={[-0.034, browBaseY, sz(0.034, 0.036) + 0.001]} rotation={[0, -0.3, -0.06]} scale={[0.028, 0.0042, 0.005]} />
                {/* Nose */}
                <mesh geometry={g.sphere} material={m.skin} position={[0, -0.006, sz(0, -0.006) - 0.004]} rotation={[-0.22, 0, 0]} scale={[0.011 * p.noseW, 0.024 * p.noseL, 0.014]} />
                <group ref={noseWings}>
                  <mesh geometry={g.sphere} material={m.skin} position={[0, -0.026 - 0.005 * (p.noseL - 1), sz(0, -0.026) + 0.004]} scale={0.0095 * Math.sqrt(p.noseW)} />
                  <mesh geometry={g.sphere} material={m.skin} position={[0.0105 * p.noseW, -0.029, sz(0.0105, -0.029) - 0.0035]} scale={0.0058} />
                  <mesh geometry={g.sphere} material={m.skin} position={[-0.0105 * p.noseW, -0.029, sz(0.0105, -0.029) - 0.0035]} scale={0.0058} />
                </group>
                {/* Mouth */}
                <group ref={mouth}>
                  <mesh ref={mouthHole} geometry={g.disc} material={m.mouth} position={[0, -0.0488, lipZ + 0.0024]} scale={[0.02, 0.0012, 1]} />
                  <mesh geometry={g.box} material={m.teeth} position={[0, -0.0478, lipZ + 0.0032]} scale={[0.024, 0.005, 0.0012]} />
                  <group ref={upperLip} position={[0, -0.0435, lipZ]}>
                    {([1, -1] as const).map((s) => (
                      <group key={s} rotation={[0, s * 0.35, 0]}>
                        <group ref={s === 1 ? upperL : upperR}>
                          <mesh geometry={g.capsule} material={m.lip} position={[s * 0.0115, 0, 0]} rotation={[0, 0, Math.PI / 2]} scale={[0.0046 * p.lips, 0.015, 0.0046 * p.lips]} />
                        </group>
                      </group>
                    ))}
                  </group>
                </group>
                {/* Jaw (pivot near the ear line) */}
                <group ref={jaw} position={[0, -0.03, 0]}>
                  <mesh geometry={g.sphere} material={m.skin} position={[0, -0.067 - 0.008 * p.chin, sz(0, -0.097) - 0.015]} scale={[0.025 * p.jaw, 0.017 * (1 + 0.25 * p.chin), 0.02]} />
                  <mesh geometry={g.box} material={m.teeth} position={[0, -0.0215, lipZ + 0.003]} scale={[0.02, 0.0038, 0.0012]} />
                  <group ref={lowerLip} position={[0, -0.0235, 0.078]}>
                    {([1, -1] as const).map((s) => (
                      <group key={s} rotation={[0, s * 0.35, 0]}>
                        <group ref={s === 1 ? lowerL : lowerR}>
                          <mesh geometry={g.capsule} material={m.lip} position={[s * 0.0105, 0, 0]} rotation={[0, 0, Math.PI / 2]} scale={[0.0056 * p.lips, 0.012, 0.0056 * p.lips]} />
                        </group>
                      </group>
                    ))}
                  </group>
                  {config.facialHair === "full-beard" && (
                    <mesh geometry={g.beardShell} material={m.hair} scale={[0.082 * p.jaw, 0.098, 0.096]} />
                  )}
                  {config.facialHair === "stubble" && (
                    <mesh geometry={g.beardShell} material={m.stubble} scale={[0.0775 * p.jaw, 0.094, 0.0905]} renderOrder={2} />
                  )}
                  {config.facialHair === "goatee" && (
                    <mesh geometry={g.sphere} material={m.hair} position={[0, -0.074 - 0.008 * p.chin, sz(0, -0.1) - 0.008]} scale={[0.02, 0.026, 0.016]} />
                  )}
                </group>
                {(config.facialHair === "moustache" || config.facialHair === "goatee" || config.facialHair === "full-beard") &&
                  ([1, -1] as const).map((s) => (
                    <mesh key={s} geometry={g.capsule} material={m.hair} position={[s * 0.012, -0.0385, sz(0, -0.039) + 0.001]} rotation={[0, s * 0.3, s * (Math.PI / 2 + 0.28)]} scale={[0.0042, 0.012, 0.0042]} />
                  ))}
                {config.facialHair === "full-beard" &&
                  ([1, -1] as const).map((s) => (
                    <mesh key={`sb${s}`} geometry={g.capsule} material={m.hair} position={[s * 0.077, -0.03, 0.012]} scale={[0.008, 0.035, 0.018]} />
                  ))}
                {/* Freckles */}
                <instancedMesh ref={frecklesRef} args={[g.disc, m.freckle, 46]} frustumCulled={false} />
                {/* Hair */}
                {scalp && <mesh geometry={scalp} material={m.hair} scale={[p.headWidth, 1, HEAD_DEPTH]} castShadow />}
                {config.hairstyle === "short" && (
                  <mesh geometry={g.sphere} material={m.hair} position={[0, 0.098 + 0.01 * fh, 0.062]} rotation={[0.5, 0, 0]} scale={[0.06, 0.02, 0.032]} />
                )}
                {config.hairstyle === "side-part" && (
                  <>
                    <mesh geometry={g.sphere} material={m.hair} position={[0.012, 0.11 + 0.01 * fh, 0.004]} rotation={[0, 0, -0.15]} scale={[0.072, 0.034, 0.088]} castShadow />
                    <mesh geometry={g.sphere} material={m.hair} position={[-0.018, 0.1 + 0.01 * fh, 0.066]} rotation={[0.35, 0, 0.3]} scale={[0.052, 0.022, 0.03]} />
                  </>
                )}
                {curly && <instancedMesh ref={curlsRef} args={[g.sphereLow, m.hair, 48]} castShadow />}
                {config.hairstyle === "long" && (
                  <>
                    <mesh geometry={g.hairBack} material={m.hair} position={[0, -0.07, -0.012]} scale={[0.093, 0.25, 0.1]} castShadow />
                    <mesh geometry={g.capsule} material={m.hair} position={[0.08, -0.035, 0.018]} scale={[0.016, 0.1, 0.024]} />
                    <mesh geometry={g.capsule} material={m.hair} position={[-0.08, -0.035, 0.018]} scale={[0.016, 0.1, 0.024]} />
                  </>
                )}
                {config.hairstyle === "bun" && (
                  <mesh geometry={g.sphere} material={m.hair} position={[0, 0.1, -0.078]} scale={0.042} castShadow />
                )}
                {/* Headwear & eyewear */}
                {acc.has("cap") && (
                  <group position={[0, 0.04, 0]} rotation={[-0.12, 0, 0]}>
                    <mesh geometry={g.hairCapBuzz} material={m.primary} scale={[0.1, 0.105, 0.112]} />
                    <mesh geometry={g.cylinder} material={m.primary} position={[0, 0.0, 0.11]} scale={[0.075, 0.004, 0.06]} />
                  </group>
                )}
                {acc.has("fedora") && (
                  <group position={[0, 0.105, -0.004]} rotation={[-0.08, 0, 0]}>
                    <mesh geometry={g.cylinder} material={m.metal} position={[0, 0.045, 0]} scale={[0.09, 0.09, 0.1]} castShadow />
                    <mesh geometry={g.cylinder} material={m.metal} scale={[0.16, 0.005, 0.17]} castShadow />
                    <mesh geometry={g.cylinder} material={m.gold} position={[0, 0.012, 0]} scale={[0.092, 0.014, 0.102]} />
                  </group>
                )}
                {(acc.has("glasses") || acc.has("sunglasses")) && (
                  <group position={[0, eyeY, eyeZ + 0.0175]}>
                    {([1, -1] as const).map((s) => (
                      <group key={s} position={[s * 0.032, 0, 0]}>
                        <mesh geometry={g.torus} material={acc.has("sunglasses") ? m.metal : m.gold} scale={[0.017, 0.014, 0.012]} />
                        {acc.has("sunglasses") && <mesh geometry={g.disc} material={m.lens} scale={[0.0168, 0.0138, 1]} />}
                        <mesh geometry={g.box} material={m.metal} position={[s * 0.05, 0.002, -0.04]} rotation={[0, s * -0.12, 0]} scale={[0.002, 0.003, 0.085]} />
                      </group>
                    ))}
                    <mesh geometry={g.box} material={acc.has("sunglasses") ? m.metal : m.gold} position={[0, 0.004, 0]} scale={[0.026, 0.002, 0.002]} />
                  </group>
                )}
              </group>
            </group>
          </group>
        </group>
      </group>
    </group>
  );
}
