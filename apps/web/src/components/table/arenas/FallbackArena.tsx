"use client";
import type { ArenaDefinition } from "@pokertop/shared";
import * as THREE from "three";
import type { GraphicsProfile } from "@/lib/graphics";
import { ArenaEnvironment, ReflectiveFloor } from "./common";

/** Shared shell for arenas that don't have a bespoke environment yet, tinted by their lighting. */
export function FallbackArena({ arena, profile }: { arena: ArenaDefinition; profile: GraphicsProfile }) {
  const { key, accent, ambient, timeOfDay } = arena.lighting;
  const bg = timeOfDay === "day" ? "#2a3240" : timeOfDay === "dusk" ? "#1e1622" : timeOfDay === "space" ? "#03040a" : "#07090d";
  return (
    <group>
      <color attach="background" args={[bg]} />
      <fog attach="fog" args={[bg, 8, 30]} />
      <ReflectiveFloor size={[30, 30]} resolution={profile.reflectorResolution} color="#15181e" mirror={0.35} />
      <mesh position={[0, 3, 0]}>
        <cylinderGeometry args={[11, 11, 6, 64, 1, true]} />
        <meshStandardMaterial color="#0e1116" roughness={0.9} side={THREE.BackSide} />
      </mesh>
      <mesh position={[0, 3.2, 0]} rotation={[Math.PI / 2, 0, 0]}>
        <torusGeometry args={[2.2, 0.02, 8, 96]} />
        <meshBasicMaterial color={accent} toneMapped={false} />
      </mesh>
      {Array.from({ length: 12 }, (_, i) => {
        const a = (i / 12) * Math.PI * 2;
        return (
          <mesh key={i} position={[Math.cos(a) * 10.9, 2.5, Math.sin(a) * 10.9]} rotation={[0, -a + Math.PI / 2, 0]}>
            <boxGeometry args={[0.05, 3.5, 0.05]} />
            <meshBasicMaterial color={accent} toneMapped={false} />
          </mesh>
        );
      })}
      <hemisphereLight args={[key, "#050505", ambient * 1.3]} />
      <spotLight position={[0, 3.6, 0.3]} angle={0.7} penumbra={0.6} intensity={36} distance={9} color={key}
        castShadow={profile.shadows} shadow-mapSize={[profile.shadowMapSize, profile.shadowMapSize]} shadow-bias={-0.0004} />
      {profile.reflectorResolution > 0 && <ArenaEnvironment key1={key} accent={accent} />}
    </group>
  );
}
