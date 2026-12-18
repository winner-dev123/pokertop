"use client";
import { type Ref, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { drawCardAtlas } from "@/lib/cards/atlas";
import { type Card, cardIndex } from "@/lib/cards/deck";
import { BACK_INDEX, CARD_ASPECT, atlasUv } from "@/lib/cards/layout";
import { CHIP_SET, type ChipDenomination, stackChips, stackOffset } from "@/lib/table/chips";
import type { TableDims } from "@/lib/table/seats";
import { drawFelt, makeCanvasTexture, useCanvasTexture } from "../three/textures";

export const CARD_W = 0.075;
export const CARD_H = CARD_W * CARD_ASPECT;
export const CHIP_R = 0.021;
export const CHIP_H = 0.0045;

class EllipseCurve3 extends THREE.Curve<THREE.Vector3> {
  constructor(private rx: number, private rz: number, private y: number) {
    super();
  }
  override getPoint(t: number, target = new THREE.Vector3()): THREE.Vector3 {
    const a = t * Math.PI * 2;
    return target.set(Math.cos(a) * this.rx, this.y, Math.sin(a) * this.rz);
  }
}

/** Oval table: felt, padded leather rail with a gold inlay, apron and pedestal. */
export function PokerTable({ dims, feltColor, accent }: { dims: TableDims; feltColor: string; accent: string }) {
  const felt = useCanvasTexture(`felt-${accent}`, 1024, 1024, drawFelt(accent));
  const { rail, inlay } = useMemo(() => {
    const rail = new THREE.TubeGeometry(new EllipseCurve3(dims.rx + 0.06, dims.rz + 0.06, 0), 160, 0.075, 14, true);
    const inlay = new THREE.TubeGeometry(new EllipseCurve3(dims.rx - 0.03, dims.rz - 0.03, 0), 160, 0.006, 6, true);
    return { rail, inlay };
  }, [dims.rx, dims.rz]);
  useEffect(() => () => { rail.dispose(); inlay.dispose(); }, [rail, inlay]);
  const y = dims.height;
  return (
    <group>
      <mesh position={[0, y - 0.02, 0]} scale={[dims.rx + 0.02, 1, dims.rz + 0.02]} receiveShadow>
        <cylinderGeometry args={[1, 1, 0.04, 96]} />
        <meshStandardMaterial color={feltColor} map={felt} roughness={0.95} metalness={0} />
      </mesh>
      <mesh geometry={rail} position={[0, y + 0.01, 0]} castShadow receiveShadow>
        <meshStandardMaterial color="#121418" roughness={0.42} metalness={0.05} />
      </mesh>
      <mesh geometry={inlay} position={[0, y + 0.002, 0]}>
        <meshStandardMaterial color={accent} roughness={0.25} metalness={1} />
      </mesh>
      <mesh position={[0, y - 0.09, 0]} scale={[dims.rx + 0.08, 1, dims.rz + 0.08]} castShadow>
        <cylinderGeometry args={[1, 0.94, 0.12, 64]} />
        <meshStandardMaterial color="#17110d" roughness={0.55} metalness={0.1} />
      </mesh>
      <mesh position={[0, (y - 0.15) / 2, 0]} castShadow>
        <cylinderGeometry args={[0.16, 0.22, y - 0.15, 24]} />
        <meshStandardMaterial color="#0e0f12" roughness={0.4} metalness={0.6} />
      </mesh>
      <mesh position={[0, 0.02, 0]} scale={[dims.rx * 0.45, 1, dims.rz * 0.5]} receiveShadow>
        <cylinderGeometry args={[1, 1, 0.04, 48]} />
        <meshStandardMaterial color="#0e0f12" roughness={0.4} metalness={0.6} />
      </mesh>
    </group>
  );
}

export function Chair({ accent }: { accent: string }) {
  return (
    <group>
      <mesh position={[0, 0.44, -0.02]} castShadow receiveShadow>
        <boxGeometry args={[0.5, 0.08, 0.48]} />
        <meshStandardMaterial color="#15171c" roughness={0.5} />
      </mesh>
      <mesh position={[0, 0.8, -0.25]} rotation={[-0.12, 0, 0]} castShadow>
        <boxGeometry args={[0.48, 0.62, 0.07]} />
        <meshStandardMaterial color="#15171c" roughness={0.5} />
      </mesh>
      <mesh position={[0, 0.2, -0.02]}>
        <cylinderGeometry args={[0.03, 0.03, 0.4, 12]} />
        <meshStandardMaterial color={accent} roughness={0.3} metalness={1} />
      </mesh>
      <mesh position={[0, 0.015, -0.02]}>
        <cylinderGeometry args={[0.22, 0.24, 0.03, 24]} />
        <meshStandardMaterial color="#0d0e11" roughness={0.4} metalness={0.7} />
      </mesh>
    </group>
  );
}

/** Shared atlas texture + per-card UV-mapped geometries (52 faces + back). */
export class CardAssets {
  readonly texture: THREE.CanvasTexture;
  readonly material: THREE.MeshStandardMaterial;
  private readonly geos = new Map<number, THREE.PlaneGeometry>();

  constructor() {
    this.texture = new THREE.CanvasTexture(drawCardAtlas());
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.anisotropy = 8;
    this.material = new THREE.MeshStandardMaterial({ map: this.texture, roughness: 0.42, metalness: 0, alphaTest: 0.5, side: THREE.FrontSide });
  }

  geometry(index: number): THREE.PlaneGeometry {
    let g = this.geos.get(index);
    if (!g) {
      g = new THREE.PlaneGeometry(CARD_W, CARD_H);
      const { u0, v0, u1, v1 } = atlasUv(index);
      const uv = g.getAttribute("uv") as THREE.BufferAttribute;
      for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) ? u1 : u0, uv.getY(i) ? v1 : v0);
      uv.needsUpdate = true;
      this.geos.set(index, g);
    }
    return g;
  }

  dispose(): void {
    this.texture.dispose();
    this.material.dispose();
    for (const g of this.geos.values()) g.dispose();
    this.geos.clear();
  }
}

export function useCardAssets(): CardAssets {
  const assets = useMemo(() => new CardAssets(), []);
  useEffect(() => () => assets.dispose(), [assets]);
  return assets;
}

/**
 * A card lying on the felt. The inner flip group rotates around the card's long
 * axis: flip = 0 face up, 1 face down. Front and back are separate planes.
 */
export function CardMesh({ assets, card, flipRef }: { assets: CardAssets; card: Card | null; flipRef?: Ref<THREE.Group> }) {
  return (
    <group rotation={[-Math.PI / 2, 0, 0]}>
      <group ref={flipRef}>
        {card && <mesh geometry={assets.geometry(cardIndex(card))} material={assets.material} position={[0, 0, 0.0004]} castShadow />}
        <mesh geometry={assets.geometry(BACK_INDEX)} material={assets.material} rotation={[0, Math.PI, 0]} position={[0, 0, -0.0004]} />
      </group>
    </group>
  );
}

// --- Chips ------------------------------------------------------------------

function chipTextures(d: ChipDenomination) {
  const side = makeCanvasTexture(128, 16, (ctx, w, h) => {
    ctx.fillStyle = d.color;
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = d.stripe;
    for (let i = 0; i < 8; i++) ctx.fillRect(i * (w / 8) + 3, 0, w / 16, h);
  });
  const top = makeCanvasTexture(128, 128, (ctx, w) => {
    const c = w / 2;
    ctx.fillStyle = d.color;
    ctx.fillRect(0, 0, w, w);
    ctx.fillStyle = d.stripe;
    for (let i = 0; i < 8; i++) {
      ctx.save();
      ctx.translate(c, c);
      ctx.rotate((i * Math.PI) / 4);
      ctx.fillRect(-6, -c, 12, 16);
      ctx.restore();
    }
    ctx.strokeStyle = d.stripe;
    ctx.globalAlpha = 0.6;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(c, c, c * 0.62, 0, Math.PI * 2);
    ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.fillStyle = d.stripe;
    ctx.font = `600 ${w * 0.2}px 'Space Grotesk', sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(d.value >= 1000 ? `${d.value / 1000}K` : String(d.value), c, c);
  });
  return { side, top };
}

export class ChipAssets {
  readonly geometry = new THREE.CylinderGeometry(CHIP_R, CHIP_R, CHIP_H, 28);
  readonly materials = new Map<number, THREE.Material[]>();
  private readonly textures: THREE.Texture[] = [];
  constructor() {
    for (const d of CHIP_SET) {
      const { side, top } = chipTextures(d);
      this.textures.push(side, top);
      const sideMat = new THREE.MeshStandardMaterial({ map: side, roughness: 0.45 });
      const topMat = new THREE.MeshStandardMaterial({ map: top, roughness: 0.4 });
      this.materials.set(d.value, [sideMat, topMat, topMat]);
    }
  }
  dispose() {
    this.geometry.dispose();
    for (const mats of this.materials.values()) mats.forEach((m) => m.dispose());
    this.textures.forEach((t) => t.dispose());
  }
}

export function useChipAssets(): ChipAssets {
  const a = useMemo(() => new ChipAssets(), []);
  useEffect(() => () => a.dispose(), [a]);
  return a;
}

/** A cluster of chip stacks for an amount (cosmetic chip units). */
export function ChipPile({ assets, amount }: { assets: ChipAssets; amount: number }) {
  const placements = useMemo(() => stackChips(amount, 8), [amount]);
  const byDenom = useMemo(() => {
    const m = new Map<number, typeof placements>();
    for (const p of placements) m.set(p.denom.value, [...(m.get(p.denom.value) ?? []), p]);
    return [...m.entries()];
  }, [placements]);
  return (
    <group>
      {byDenom.map(([value, list]) => (
        <ChipInstances key={value} assets={assets} value={value} list={list} />
      ))}
    </group>
  );
}

function ChipInstances({ assets, value, list }: { assets: ChipAssets; value: number; list: ReturnType<typeof stackChips> }) {
  const ref = useRef<THREE.InstancedMesh>(null);
  useLayoutEffect(() => {
    const mesh = ref.current;
    if (!mesh) return;
    const o = new THREE.Object3D();
    list.forEach((p, i) => {
      const [x, z] = stackOffset(p.stack, CHIP_R);
      o.position.set(x + Math.sin(i * 12.9) * 0.0012, CHIP_H / 2 + p.level * CHIP_H * 1.02, z + Math.cos(i * 7.3) * 0.0012);
      o.rotation.set(0, i * 0.7, 0);
      o.updateMatrix();
      mesh.setMatrixAt(i, o.matrix);
    });
    mesh.count = list.length;
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
  }, [list]);
  return <instancedMesh ref={ref} args={[assets.geometry, assets.materials.get(value)!, Math.max(list.length, 1)]} castShadow receiveShadow />;
}

export function DealerButton() {
  const top = useCanvasTexture("dealer", 128, 128, (ctx, w) => {
    ctx.fillStyle = "#f4f1ea";
    ctx.fillRect(0, 0, w, w);
    ctx.strokeStyle = "#c9a96e";
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.arc(w / 2, w / 2, w * 0.42, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = "#0b0e13";
    ctx.font = `700 ${w * 0.16}px 'Space Grotesk', sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("DEALER", w / 2, w / 2);
  });
  return (
    <mesh castShadow>
      <cylinderGeometry args={[0.034, 0.034, 0.009, 32]} />
      {/* side, top, bottom */}
      <meshStandardMaterial attach="material-0" color="#e9e5dc" roughness={0.4} />
      <meshStandardMaterial attach="material-1" map={top} roughness={0.35} />
      <meshStandardMaterial attach="material-2" color="#e9e5dc" roughness={0.4} />
    </mesh>
  );
}
