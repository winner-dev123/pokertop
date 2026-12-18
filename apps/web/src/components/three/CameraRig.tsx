"use client";
import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useRef } from "react";
import * as THREE from "three";
import type { CameraShot } from "@/lib/table/camera";

const tmpPos = new THREE.Vector3();
const tmpLook = new THREE.Vector3();

/**
 * Exponentially damped camera that eases toward `shot`. With `instant` (reduced
 * motion) it cuts directly. Optional slow sway and pointer parallax.
 */
export function CameraRig({ shot, instant = false, sway = 0, parallax = 0, rate = 2.4 }: { shot: CameraShot; instant?: boolean; sway?: number; parallax?: number; rate?: number }) {
  const camera = useThree((s) => s.camera) as THREE.PerspectiveCamera;
  const look = useRef(new THREE.Vector3(...shot.target));
  const first = useRef(true);
  const pointer = useThree((s) => s.pointer);

  useEffect(() => {
    if (first.current || instant) {
      camera.position.set(...shot.position);
      look.current.set(...shot.target);
      camera.fov = shot.fov;
      camera.updateProjectionMatrix();
      camera.lookAt(look.current);
      first.current = false;
    }
  }, [shot, instant, camera]);

  useFrame((state, dt) => {
    const k = instant ? 1 : 1 - Math.exp(-Math.min(dt, 0.1) * rate);
    const t = state.clock.elapsedTime;
    tmpPos.set(...shot.position);
    if (!instant && sway) tmpPos.x += Math.sin(t * 0.07) * sway;
    if (!instant && parallax) {
      tmpPos.x += pointer.x * parallax;
      tmpPos.y += pointer.y * parallax * 0.5;
    }
    camera.position.lerp(tmpPos, k);
    tmpLook.set(...shot.target);
    look.current.lerp(tmpLook, k);
    if (Math.abs(camera.fov - shot.fov) > 0.01) {
      camera.fov += (shot.fov - camera.fov) * k;
      camera.updateProjectionMatrix();
    }
    camera.lookAt(look.current);
  });
  return null;
}
