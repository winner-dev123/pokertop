"use client";
import { Canvas, useThree } from "@react-three/fiber";
import { type ReactNode, Suspense, useEffect } from "react";
import * as THREE from "three";
import { GRAPHICS_PROFILES } from "@/lib/graphics";
import { useSettings } from "@/lib/stores/settings";
import { SceneLabelLayer, SceneLabelProvider, useSceneLabelRegistry } from "./SceneLabel";

/** On low quality, render on demand at 30 Hz to save battery on mobile. */
function FrameLimiter({ fps }: { fps: number }) {
  const invalidate = useThree((s) => s.invalidate);
  useEffect(() => {
    const id = setInterval(() => invalidate(), 1000 / fps);
    return () => clearInterval(id);
  }, [invalidate, fps]);
  return null;
}

export interface SceneCanvasProps {
  children: ReactNode;
  camera?: { position: [number, number, number]; fov: number };
  className?: string;
  label: string;
  /**
   * Minimum render resolution (device-pixel ratio) on medium/high quality. Close-up
   * scenes such as the Character Studio supersample on 1x screens so fine facial
   * detail (lashes, eyelids) stays crisp. Ignored on low quality.
   */
  minDpr?: number;
}

/** Client-only WebGL canvas configured from the graphics quality profile. */
export function SceneCanvas({ children, camera = { position: [0, 1.6, 4], fov: 40 }, className, label, minDpr }: SceneCanvasProps) {
  const quality = useSettings((s) => s.graphics);
  const profile = GRAPHICS_PROFILES[quality];
  const low = quality === "low";
  const dpr: [number, number] = minDpr && !low
    ? [Math.max(profile.dpr[0], minDpr), Math.max(profile.dpr[1], minDpr)]
    : profile.dpr;
  const labels = useSceneLabelRegistry();
  return (
    <div className={className ?? "absolute inset-0"} role="img" aria-label={label}>
      <SceneLabelProvider value={labels}>
      <Canvas
        // Remount on quality change so antialias/shadow-map settings take effect.
        key={quality}
        shadows={profile.shadows}
        dpr={dpr}
        frameloop={low ? "demand" : "always"}
        gl={{ antialias: profile.antialias, powerPreference: "high-performance", stencil: false }}
        camera={{ position: camera.position, fov: camera.fov, near: 0.05, far: 900 }}
        onCreated={({ gl }) => {
          gl.toneMapping = THREE.ACESFilmicToneMapping;
          gl.toneMappingExposure = 1.0;
          // three r187 removed PCFSoftShadowMap; PCF with light.shadow.radius gives soft edges.
          if (profile.shadows) gl.shadowMap.type = THREE.PCFShadowMap;
        }}
      >
        {low && <FrameLimiter fps={30} />}
        <Suspense fallback={null}>{children}</Suspense>
      </Canvas>
      </SceneLabelProvider>
      <SceneLabelLayer registry={labels} />
    </div>
  );
}
