"use client";
import { type AvatarConfig, getAvatarModel } from "@pokertop/shared";
import type { ThreeEvent } from "@react-three/fiber";
import { Component, type ReactNode, Suspense, useEffect, useMemo } from "react";
import { AvatarAnimator } from "@/lib/avatar/animator";
import type { AvatarDriver } from "@/lib/avatar/driver";
import type { PostureCues, SeatMotion } from "@/lib/avatar/posture";
import { GlbAvatar } from "./GlbAvatar";
import { type AvatarPose, ProceduralAvatar } from "./ProceduralAvatar";

export interface AvatarProps {
  config: AvatarConfig;
  driver: AvatarDriver;
  /** Seeds the idle layer so avatars are desynchronized (use the player id). */
  seed: string;
  pose?: AvatarPose;
  detail?: "low" | "high";
  /** Yaw angles (avatar-local) of other players, for idle glances. */
  glanceYaws?: number[];
  hideHead?: boolean;
  position?: [number, number, number];
  rotationY?: number;
  onSelect?: () => void;
  label?: string;
  /** Play the walk-in / sit-down entrance (seated, auto-rigged models). */
  entrance?: boolean;
  /** Game state for seated body language (auto-rigged models). */
  cues?: PostureCues | null;
  /** Chair shared with this seat (pushed back when the player stands up). */
  seatMotion?: SeatMotion;
}

class GlbBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(err: unknown) {
    console.warn("[avatar] GLB failed to load, using procedural avatar", err);
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

/**
 * Avatar with a pluggable backend: a GLB from the art pipeline when
 * `config.baseModel` is set (falls back on load failure), otherwise the
 * procedural preview avatar. Animation is driven by a mutable AvatarDriver.
 */
export function Avatar({ config, driver, seed, pose = "standing", detail = "high", glanceYaws, hideHead, position, rotationY = 0, onSelect, entrance = false, cues = null, seatMotion }: AvatarProps) {
  const animator = useMemo(() => new AvatarAnimator(driver, seed), [driver, seed]);
  useEffect(() => {
    animator.idle.options = { glanceYaws, tablePitch: pose === "seated" ? 0.2 : 0.12 };
  }, [animator, glanceYaws, pose]);

  // Unrigged catalog models are standing statues: they can't sit, so seated views use the procedural body.
  const model = getAvatarModel(config.baseModel);
  const useModel = !!model && (model.rigged || pose !== "seated");
  const procedural = <ProceduralAvatar config={config} animator={animator} pose={pose} detail={detail} hideHead={hideHead} />;
  const onClick = onSelect
    ? (e: ThreeEvent<MouseEvent>) => {
        e.stopPropagation();
        onSelect();
      }
    : undefined;

  return (
    <group
      position={position}
      rotation={[0, rotationY, 0]}
      onClick={onClick}
      onPointerOver={onSelect ? () => (document.body.style.cursor = "pointer") : undefined}
      onPointerOut={onSelect ? () => (document.body.style.cursor = "") : undefined}
    >
      {useModel ? (
        <GlbBoundary fallback={procedural}>
          <Suspense fallback={procedural}>
            <GlbAvatar url={`/avatars/${config.baseModel}.glb`} animator={animator} hideHead={hideHead} pose={pose} entrance={entrance}
              seed={seed} cues={cues} motion={seatMotion} crossLegs={!model.gown} />
          </Suspense>
        </GlbBoundary>
      ) : (
        procedural
      )}
    </group>
  );
}
