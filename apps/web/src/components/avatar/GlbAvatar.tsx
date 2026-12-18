"use client";
import { useGLTF } from "@react-three/drei";
import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { clone as cloneSkinned } from "three/examples/jsm/utils/SkeletonUtils.js";
import type { AvatarAnimator } from "@/lib/avatar/animator";
import { BodyRig, CHAIR_PUSHBACK, ENTRANCE, createBodyTargets, seatingPose } from "@/lib/avatar/bodyRig";
import { type PostureCues, PostureDirector, type SeatMotion } from "@/lib/avatar/posture";
import { seededRng } from "@/lib/rng";
import { buildMorphMap } from "@/lib/avatar/morphNames";

interface MorphBinding {
  mesh: THREE.Mesh;
  pairs: Array<[number, number]>;
}

interface BoneBinding {
  bone: THREE.Object3D;
  rest: THREE.Quaternion;
  share: number;
}

const IDENTITY = new THREE.Quaternion();
const q = new THREE.Quaternion();
const part = new THREE.Quaternion();

function findBone(root: THREE.Object3D, patterns: RegExp[]): THREE.Object3D | null {
  for (const re of patterns) {
    let found: THREE.Object3D | null = null;
    root.traverse((o) => {
      if (!found && (o as THREE.Bone).isBone && re.test(o.name)) found = o;
    });
    if (found) return found;
  }
  return null;
}

/**
 * Art-pipeline avatar: a GLB with ARKit-named morph targets and a humanoid rig.
 * Morph names are matched case-insensitively with common exporter prefixes stripped.
 * Auto-rigged models (rig-avatar.mjs) get a full body controller: seated avatars walk in,
 * sit down and rest their hands on the table; the tracked head rotation drives neck + head.
 * Other rigs only receive the head rotation on their head/neck bones.
 */
export function GlbAvatar({ url, animator, hideHead = false, pose = "standing", entrance = false, seed = "", cues = null, motion, crossLegs = true }: {
  url: string; animator: AvatarAnimator; hideHead?: boolean; pose?: "standing" | "seated"; entrance?: boolean;
  /** Seeds the posture director so players don't change pose in sync. */
  seed?: string;
  /** Game state steering seated body language (turn, wins) — see PostureDirector. */
  cues?: PostureCues | null;
  /** Chair shared with this seat: pushed back when the player stands up. */
  motion?: SeatMotion;
  /** False for wide gowns: legs stay uncrossed. */
  crossLegs?: boolean;
}) {
  const gltf = useGLTF(url);
  const scene = useMemo(() => cloneSkinned(gltf.scene), [gltf.scene]);
  const maxAnisotropy = useThree((s) => s.gl.capabilities.getMaxAnisotropy());

  const { morphs, bones, body, materials } = useMemo(() => {
    const morphs: MorphBinding[] = [];
    const materials: THREE.Material[] = [];
    scene.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (mesh.isMesh) {
        mesh.castShadow = true;
        // Per-instance materials so one avatar can fade in without affecting the others.
        mesh.material = Array.isArray(mesh.material) ? mesh.material.map((m) => m.clone()) : mesh.material.clone();
        materials.push(...(Array.isArray(mesh.material) ? mesh.material : [mesh.material]));
        if ((mesh as THREE.SkinnedMesh).isSkinnedMesh) mesh.frustumCulled = false; // bounds don't follow the animated pose
        // Full anisotropic filtering keeps eyes/lips sharp when viewed at an angle.
        for (const mat of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
          const std = mat as THREE.MeshStandardMaterial;
          for (const tex of [std.map, std.normalMap, std.roughnessMap, std.emissiveMap]) {
            if (tex && tex.anisotropy !== maxAnisotropy) { tex.anisotropy = maxAnisotropy; tex.needsUpdate = true; }
          }
        }
        if (mesh.morphTargetDictionary && mesh.morphTargetInfluences) {
          const pairs = buildMorphMap(mesh.morphTargetDictionary);
          if (pairs.length) morphs.push({ mesh, pairs });
        }
      }
    });
    const body = BodyRig.detect(scene);
    const bones: BoneBinding[] = [];
    const neck = findBone(scene, [/^(mixamorig:?)?neck$/i, /neck/i]);
    const head = findBone(scene, [/^(mixamorig:?)?head$/i, /^head/i, /head(?!top|_end|end)/i]);
    if (neck && !body) bones.push({ bone: neck, rest: neck.quaternion.clone(), share: 0.35 });
    if (head && !body) bones.push({ bone: head, rest: head.quaternion.clone(), share: neck ? 0.65 : 1 });
    if (hideHead && head) head.scale.setScalar(0.0001);
    return { morphs, bones, body, materials };
  }, [scene, hideHead, maxAnisotropy]);
  const targets = useMemo(() => createBodyTargets(), []);
  const director = useMemo(() => new PostureDirector(seededRng(`posture:${seed}`), crossLegs), [seed, crossLegs]);
  const cuesRef = useRef(cues);
  useEffect(() => { cuesRef.current = cues; }, [cues]);
  useEffect(() => () => { if (motion) motion.chairBack = 0; }, [motion]);
  // Seconds since this avatar appeared at its seat (drives the walk-in / sit-down entrance).
  const clock = useRef(entrance ? 0 : ENTRANCE.armsEnd);
  const opacity = useRef(-1);
  useEffect(() => {
    clock.current = entrance ? 0 : ENTRANCE.armsEnd;
  }, [entrance, pose]);
  useEffect(() => () => { for (const m of materials) m.dispose(); }, [materials]);

  useFrame((_, dt) => {
    animator.update(dt, performance.now());
    const bs = animator.bs;
    for (const { mesh, pairs } of morphs) {
      const inf = mesh.morphTargetInfluences!;
      for (const [mi, ai] of pairs) inf[mi] = bs[ai]!;
    }
    if (body) {
      let alpha = 1;
      if (pose === "seated") {
        clock.current += Math.min(dt, 0.1);
        const settled = clock.current >= ENTRANCE.armsEnd;
        const posture = settled ? director.update(Math.min(dt, 0.1), cuesRef.current) : undefined;
        alpha = seatingPose(body, clock.current, animator.breath, targets, posture);
        if (motion) motion.chairBack = posture ? CHAIR_PUSHBACK * Math.min(1, posture.stand * 1.6) : 0;
        body.apply(targets, animator.headQuat);
      } else {
        body.apply(null, animator.headQuat);
      }
      if (alpha !== opacity.current) {
        opacity.current = alpha;
        for (const m of materials) {
          m.transparent = alpha < 1;
          m.opacity = alpha;
          m.depthWrite = alpha >= 1;
          m.needsUpdate = true;
        }
      }
    }
    q.set(animator.headQuat[0], animator.headQuat[1], animator.headQuat[2], animator.headQuat[3]);
    for (const b of bones) {
      part.slerpQuaternions(IDENTITY, q, b.share);
      b.bone.quaternion.copy(b.rest).multiply(part);
    }
  });

  return <primitive object={scene} />;
}
