"use client";
import type { AvatarConfig } from "@pokertop/shared";
import { useMemo } from "react";
import * as THREE from "three";
import { Avatar } from "@/components/avatar/Avatar";
import { ArenaEnvironment, ReflectiveFloor } from "@/components/table/arenas/common";
import { CameraRig } from "@/components/three/CameraRig";
import { PostFX } from "@/components/three/PostFX";
import { SceneCanvas } from "@/components/three/SceneCanvas";
import { drawMarble, useCanvasTexture } from "@/components/three/textures";
import { t } from "@/i18n";
import { localDriver } from "@/lib/face/localTracking";
import { GRAPHICS_PROFILES } from "@/lib/graphics";
import { useSettings } from "@/lib/stores/settings";
import type { CameraShot } from "@/lib/table/camera";

export type LobbyFocus = "home" | "close" | "wide";

const SHOTS: Record<LobbyFocus, CameraShot> = {
  // Camera offset to the right so the avatar sits left of the overlay panels.
  home: { position: [0.95, 1.5, 3.6], target: [0.85, 1.1, 0], fov: 36 },
  close: { position: [0.35, 1.62, 1.35], target: [0.28, 1.55, 0], fov: 32 },
  wide: { position: [1.6, 2.1, 5.6], target: [1.2, 1.0, 0], fov: 40 },
};

function Lounge() {
  const quality = useSettings((s) => s.graphics);
  const profile = GRAPHICS_PROFILES[quality];
  const marble = useCanvasTexture("marble-lobby", 1024, 1024, drawMarble, { repeat: [5, 5] });
  const strips = useMemo(() => Array.from({ length: 9 }, (_, i) => (i - 4) * 1.6), []);
  return (
    <group>
      <color attach="background" args={["#07090d"]} />
      <fog attach="fog" args={["#07090d", 7, 22]} />
      <ReflectiveFloor size={[24, 24]} map={marble} resolution={profile.reflectorResolution} color="#8c8c92" mirror={0.45} roughness={0.6} />
      {/* Curved back wall with champagne light strips */}
      <mesh position={[0, 2.5, 0]} rotation={[0, Math.PI, 0]}>
        <cylinderGeometry args={[7, 7, 5, 64, 1, true, -Math.PI / 2.2, Math.PI / 1.1]} />
        <meshStandardMaterial color="#0f1217" roughness={0.85} side={THREE.DoubleSide} />
      </mesh>
      {strips.map((x) => {
        const z = -Math.sqrt(Math.max(0, 49 - x * x)) + 0.05;
        return (
          <mesh key={x} position={[x, 2.4, z]} rotation={[0, Math.atan2(-x, -z) + Math.PI, 0]}>
            <boxGeometry args={[0.025, 4.2, 0.02]} />
            <meshBasicMaterial color="#c9a96e" toneMapped={false} />
          </mesh>
        );
      })}
      {/* Pedestal */}
      <mesh position={[0, 0.03, 0]} receiveShadow>
        <cylinderGeometry args={[0.75, 0.8, 0.06, 64]} />
        <meshStandardMaterial color="#111419" roughness={0.35} metalness={0.6} />
      </mesh>
      <mesh position={[0, 0.062, 0]} rotation={[Math.PI / 2, 0, 0]}>
        <torusGeometry args={[0.77, 0.006, 8, 96]} />
        <meshBasicMaterial color="#c9a96e" toneMapped={false} />
      </mesh>
      {/* Background table silhouette and lounge chairs */}
      <group position={[3.4, 0, -3.2]} rotation={[0, -0.5, 0]}>
        <mesh position={[0, 0.74, 0]} scale={[1.2, 1, 0.7]} castShadow receiveShadow>
          <cylinderGeometry args={[1, 1, 0.06, 48]} />
          <meshStandardMaterial color="#14634e" roughness={0.9} />
        </mesh>
        <mesh position={[0, 0.37, 0]}>
          <cylinderGeometry args={[0.12, 0.2, 0.7, 16]} />
          <meshStandardMaterial color="#0e0f12" roughness={0.4} metalness={0.6} />
        </mesh>
        <pointLight position={[0, 2.2, 0]} intensity={5} distance={4} color="#ffd9a8" />
      </group>
      {[-2.6, -3.6].map((x, i) => (
        <group key={x} position={[x, 0, -1.6 - i * 1.4]} rotation={[0, 0.6, 0]}>
          <mesh position={[0, 0.3, 0]} castShadow>
            <boxGeometry args={[0.9, 0.4, 0.85]} />
            <meshStandardMaterial color="#191c22" roughness={0.6} />
          </mesh>
          <mesh position={[0, 0.7, -0.36]} castShadow>
            <boxGeometry args={[0.9, 0.6, 0.15]} />
            <meshStandardMaterial color="#191c22" roughness={0.6} />
          </mesh>
        </group>
      ))}
      <hemisphereLight args={["#3a4560", "#070707", 0.5]} />
      <spotLight position={[1.8, 4.2, 3]} angle={0.45} penumbra={0.8} intensity={55} color="#ffe2bf" castShadow={profile.shadows}
        shadow-mapSize={[profile.shadowMapSize, profile.shadowMapSize]} shadow-bias={-0.0004} />
      <pointLight position={[-1.6, 2.2, -1.2]} intensity={6} distance={6} color="#38c8e8" />
      <pointLight position={[1.4, 1.6, 1.8]} intensity={2.5} distance={5} color="#ffd9a8" />
      {profile.reflectorResolution > 0 && <ArenaEnvironment key1="#ffe2bf" accent="#c9a96e" />}
    </group>
  );
}

export default function LobbyScene({ config, seed, focus, reducedMotion }: { config: AvatarConfig; seed: string; focus: LobbyFocus; reducedMotion: boolean }) {
  return (
    <SceneCanvas label={t("lobby.avatarLabel")} camera={{ position: SHOTS.home.position, fov: SHOTS.home.fov }}>
      <Lounge />
      <Avatar config={config} driver={localDriver} seed={seed} pose="standing" position={[0, 0.06, 0]} />
      <CameraRig shot={SHOTS[focus]} instant={reducedMotion} parallax={reducedMotion ? 0 : 0.18} rate={1.8} />
      <PostFX />
    </SceneCanvas>
  );
}
