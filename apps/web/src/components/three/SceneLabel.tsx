"use client";
/**
 * HTML labels anchored to 3D positions — a replacement for drei's <Html>.
 *
 * drei's <Html> mounts a separate React root per label and unmounts it
 * synchronously from an effect cleanup. Under React 19 that logs "Attempted to
 * synchronously unmount a root while React was already rendering" and, when a
 * page with labels is navigated away from, can throw
 * "removeChild: The node to be removed is not a child of this node".
 *
 * Here the label content is rendered by the page's own React tree in a DOM layer
 * laid over the canvas (<SceneLabelLayer>), and each frame the 3D anchor only
 * writes a CSS transform onto its element. No extra roots, nothing to race.
 */
import { useFrame } from "@react-three/fiber";
import {
  createContext, type ReactNode, useContext, useEffect, useId, useRef, useState, useSyncExternalStore,
} from "react";
import * as THREE from "three";

interface LabelEntry {
  content: ReactNode;
}

export class SceneLabelRegistry {
  private entries = new Map<string, LabelEntry>();
  private snapshot: Array<[string, LabelEntry]> = [];
  private listeners = new Set<() => void>();
  readonly elements = new Map<string, HTMLDivElement>();

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  getSnapshot = () => this.snapshot;

  set(id: string, entry: LabelEntry): void {
    this.entries.set(id, entry);
    this.emit();
  }
  delete(id: string): void {
    if (this.entries.delete(id)) this.emit();
  }
  private emit(): void {
    this.snapshot = [...this.entries];
    for (const l of this.listeners) l();
  }
}

const RegistryContext = createContext<SceneLabelRegistry | null>(null);
const EMPTY: Array<[string, LabelEntry]> = [];

export function useSceneLabelRegistry(): SceneLabelRegistry {
  return useState(() => new SceneLabelRegistry())[0];
}
export const SceneLabelProvider = RegistryContext.Provider;

/** DOM overlay; render as a sibling of <Canvas> inside the same positioned box. */
export function SceneLabelLayer({ registry }: { registry: SceneLabelRegistry }) {
  const entries = useSyncExternalStore(registry.subscribe, registry.getSnapshot, () => EMPTY);
  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden">
      {entries.map(([id, entry]) => (
        <div
          key={id}
          ref={(el) => {
            if (el) registry.elements.set(id, el);
            else registry.elements.delete(id);
          }}
          // Hidden until the first frame positions it, so labels never flash at (0, 0).
          style={{ position: "absolute", left: 0, top: 0, transformOrigin: "0 0", visibility: "hidden", willChange: "transform" }}
        >
          <div style={{ transform: "translate3d(-50%, -50%, 0)" }}>{entry.content}</div>
        </div>
      ))}
    </div>
  );
}

const objPos = new THREE.Vector3();
const camPos = new THREE.Vector3();
const camDir = new THREE.Vector3();
const toObj = new THREE.Vector3();
const ndc = new THREE.Vector3();

export interface SceneLabelProps {
  position?: [number, number, number];
  /** Same meaning as drei's: label scales with distance when set; constant pixel size otherwise. */
  distanceFactor?: number;
  /** [near, far] z-index range mapped across camera depth. */
  zIndexRange?: [number, number];
  /** Upper bound for distance scaling, so a label right next to the camera can't cover the view. */
  maxScale?: number;
  children: ReactNode;
}

/** Place inside the R3F scene. Renders nothing in 3D except an anchor group. */
export function SceneLabel({ position, distanceFactor, zIndexRange = [100, 0], maxScale = 1.15, children }: SceneLabelProps) {
  const registry = useContext(RegistryContext);
  const id = useId();
  const anchor = useRef<THREE.Group>(null);

  useEffect(() => {
    registry?.set(id, { content: children });
  }, [registry, id, children]);
  useEffect(() => () => registry?.delete(id), [registry, id]);

  useFrame(({ camera, size }) => {
    const el = registry?.elements.get(id);
    const g = anchor.current;
    if (!el || !g) return;
    g.updateWorldMatrix(true, false);
    objPos.setFromMatrixPosition(g.matrixWorld);
    camPos.setFromMatrixPosition(camera.matrixWorld);
    camera.getWorldDirection(camDir);
    if (toObj.subVectors(objPos, camPos).dot(camDir) <= 0) {
      el.style.visibility = "hidden"; // behind the camera
      return;
    }
    ndc.copy(objPos).project(camera);
    const x = (ndc.x * 0.5 + 0.5) * size.width;
    const y = (-ndc.y * 0.5 + 0.5) * size.height;
    const dist = objPos.distanceTo(camPos);
    let scale = 1;
    if (distanceFactor !== undefined && camera instanceof THREE.PerspectiveCamera) {
      scale = Math.min(maxScale, distanceFactor / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) * dist));
    }
    const [zNear, zFar] = zIndexRange;
    const far = (camera as THREE.PerspectiveCamera).far ?? 1000;
    const near = (camera as THREE.PerspectiveCamera).near ?? 0.1;
    const z = Math.round(zNear + (zFar - zNear) * Math.min(Math.max((dist - near) / (far - near), 0), 1));
    el.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) scale(${scale.toFixed(4)})`;
    el.style.zIndex = String(z);
    el.style.visibility = "visible";
  });

  return <group ref={anchor} position={position} />;
}
