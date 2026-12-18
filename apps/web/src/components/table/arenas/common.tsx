"use client";
import { Environment, Lightformer, MeshReflectorMaterial } from "@react-three/drei";
import type { ReactNode } from "react";
import type * as THREE from "three";

/** Reflective floor; falls back to a glossy standard material when resolution is 0. */
export function ReflectiveFloor({ size, map, resolution, color, mirror = 0.45, roughness = 0.6, children }: {
  size: [number, number]; map?: THREE.Texture; resolution: number; color: string; mirror?: number; roughness?: number; children?: ReactNode;
}) {
  return (
    <mesh rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
      <planeGeometry args={size} />
      {resolution > 0 ? (
        <MeshReflectorMaterial
          map={map}
          color={color}
          resolution={resolution}
          mirror={mirror}
          blur={[300, 80]}
          mixBlur={0.9}
          mixStrength={1.6}
          mixContrast={1}
          depthScale={0.6}
          minDepthThreshold={0.4}
          maxDepthThreshold={1.2}
          roughness={roughness}
          metalness={0.4}
        />
      ) : (
        <meshStandardMaterial map={map} color={color} roughness={Math.min(roughness, 0.35)} metalness={0.3} />
      )}
      {children}
    </mesh>
  );
}

/** Local studio-style environment map for metal/gloss reflections (no HDR download). */
export function ArenaEnvironment({ key1, accent, intensity = 1 }: { key1: string; accent: string; intensity?: number }) {
  return (
    <Environment frames={1} resolution={128} environmentIntensity={0.35 * intensity}>
      <Lightformer form="rect" intensity={2.5} color={key1} position={[0, 5, 0]} rotation-x={Math.PI / 2} scale={[6, 3, 1]} />
      <Lightformer form="rect" intensity={1.2} color={accent} position={[-6, 2, -3]} rotation-y={Math.PI / 2.5} scale={[4, 2, 1]} />
      <Lightformer form="ring" intensity={0.8} color="#ffffff" position={[6, 2, 3]} rotation-y={-Math.PI / 2.5} scale={2} />
    </Environment>
  );
}
