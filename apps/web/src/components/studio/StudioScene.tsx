"use client";
import { type AvatarConfig, getAvatarModel } from "@pokertop/shared";
import { ContactShadows, OrbitControls } from "@react-three/drei";
import { useFrame } from "@react-three/fiber";
import { type ComponentRef, type RefObject, useEffect, useRef } from "react";
import * as THREE from "three";
import { Avatar } from "@/components/avatar/Avatar";
import { ArenaEnvironment } from "@/components/table/arenas/common";
import { PostFX } from "@/components/three/PostFX";
import { SceneCanvas } from "@/components/three/SceneCanvas";
import { t } from "@/i18n";
import { localDriver } from "@/lib/face/localTracking";

export type StudioView = "face" | "body";
type OrbitControlsImpl = ComponentRef<typeof OrbitControls>;

type ViewPreset = { pos: THREE.Vector3; target: THREE.Vector3 };
const VIEWS: Record<StudioView, ViewPreset> = {
  face: { pos: new THREE.Vector3(0.12, 1.64, 0.78), target: new THREE.Vector3(0, 1.6, 0) },
  body: { pos: new THREE.Vector3(0.6, 1.2, 3.9), target: new THREE.Vector3(0, 0.88, 0) },
};

/** Face close-up for a catalog model, aimed at its actual eyes (heights and depths differ per model). */
function viewFor(view: StudioView, baseModel: string | null): ViewPreset {
  const face = getAvatarModel(baseModel)?.face;
  if (view !== "face" || !face) return VIEWS[view];
  const target = new THREE.Vector3(face.x, face.eyeY - 0.03, face.noseZ - 0.08);
  return { target, pos: target.clone().add(new THREE.Vector3(0.08, 0.02, 0.62)) };
}

/** Eases the orbit camera to a preset, then hands control back to the user. */
function ViewAnimator({ view, baseModel, controls, instant }: { view: StudioView; baseModel: string | null; controls: RefObject<OrbitControlsImpl | null>; instant: boolean }) {
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
  }, [view, baseModel]);
  useFrame(({ camera }, dt) => {
    const c = controls.current;
    if (!active.current || !c) return;
    const goal = viewFor(view, baseModel);
    const k = instant ? 1 : 1 - Math.exp(-Math.min(dt, 0.1) * 4);
    camera.position.lerp(goal.pos, k);
    c.target.lerp(goal.target, k);
    c.update();
    // Both must converge: the camera starts at the body preset, so checking position alone
    // stopped on the first frame while still looking at the origin (head out of frame).
    if (camera.position.distanceTo(goal.pos) < 0.005 && c.target.distanceTo(goal.target) < 0.005) active.current = false;
  });
  return null;
}

export default function StudioScene({ config, view, turntable, reducedMotion, seed }: { config: AvatarConfig; view: StudioView; turntable: boolean; reducedMotion: boolean; seed: string }) {
  const controls = useRef<OrbitControlsImpl | null>(null);
  return (
    <SceneCanvas label={t("studio.title")} camera={{ position: [0.6, 1.2, 3.9], fov: 32 }} minDpr={1.75}>
      <color attach="background" args={["#0b0e13"]} />
      <fog attach="fog" args={["#0b0e13", 6, 14]} />
      <mesh rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
        <circleGeometry args={[6, 64]} />
        <meshStandardMaterial color="#10141a" roughness={0.6} metalness={0.2} />
      </mesh>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.002, 0]}>
        <ringGeometry args={[0.85, 0.87, 96]} />
        <meshBasicMaterial color="#c9a96e" toneMapped={false} />
      </mesh>
      <ContactShadows position={[0, 0.003, 0]} opacity={0.55} scale={3} blur={2.4} far={2} resolution={512} />
      <Avatar config={config} driver={localDriver} seed={seed} pose="standing" />
      <hemisphereLight args={["#c9d4ea", "#0a0a0a", 0.55]} />
      <directionalLight position={[2.5, 3.5, 2.5]} intensity={2.4} color="#fff1dc" castShadow shadow-mapSize={[1024, 1024]} />
      <directionalLight position={[-3, 2, -2]} intensity={0.9} color="#38c8e8" />
      <pointLight position={[0, 1.7, 1.2]} intensity={1.2} distance={3} color="#ffe2c8" />
      <ArenaEnvironment key1="#fff1dc" accent="#c9a96e" />
      <OrbitControls ref={controls} makeDefault enablePan={false} minDistance={0.45} maxDistance={6} maxPolarAngle={Math.PI * 0.55}
        autoRotate={turntable && !reducedMotion} autoRotateSpeed={1.4} enableDamping />
      <ViewAnimator view={view} baseModel={config.baseModel} controls={controls} instant={reducedMotion} />
      <PostFX />
    </SceneCanvas>
  );
}
