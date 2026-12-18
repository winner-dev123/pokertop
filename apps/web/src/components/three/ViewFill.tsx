"use client";
import { useFrame } from "@react-three/fiber";
import { useEffect, useMemo } from "react";
import * as THREE from "three";

/**
 * Soft fill light from just above the camera (no shadows). Arenas light the table from one overhead
 * key, which leaves seated players' faces — turned to the table, below the lamp's cone — in shadow;
 * this lights whatever faces the viewer, like a photographer's fill, without changing the room's mood.
 */
export function ViewFill({ intensity = 1.1, color = "#fff4e8" }: { intensity?: number; color?: string }) {
  const { light, target } = useMemo(() => {
    const light = new THREE.DirectionalLight(color, intensity);
    const target = new THREE.Object3D();
    light.target = target;
    return { light, target };
  }, [color, intensity]);
  useEffect(() => () => light.dispose(), [light]);
  const fwd = useMemo(() => new THREE.Vector3(), []);

  useFrame(({ camera }) => {
    camera.getWorldDirection(fwd);
    light.position.copy(camera.position).y += 0.6;
    target.position.copy(camera.position).addScaledVector(fwd, 5);
    target.updateMatrixWorld();
  });

  return (
    <>
      <primitive object={light} />
      <primitive object={target} />
    </>
  );
}
