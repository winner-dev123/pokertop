"use client";
import { useFrame } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { SceneLabel } from "@/components/three/SceneLabel";
import { t } from "@/i18n";
import type { Card } from "@/lib/cards/deck";
import { mulberry32 } from "@/lib/rng";
import { buildDemoDeal } from "@/lib/table/demoDeal";
import type { SeatPose, TableDims } from "@/lib/table/seats";
import { CARD_W, CardMesh, ChipPile, DealerButton, useCardAssets, useChipAssets } from "./TableObjects";

interface Actor {
  card: Card | null;
  from: THREE.Vector3;
  to: THREE.Vector3;
  yaw: number;
  dealAt: number;
  flipAt: number | null;
}

const ease = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : 1 - Math.pow(1 - x, 3));

/**
 * Cosmetic, locally generated deal animation for sandbox mode. It is not a real
 * hand and has no connection to any balance or provider state.
 */
export function DemoDeal({ seats, occupied, dims, instant, cycle, onOwnCards }: {
  seats: readonly SeatPose[];
  occupied: number[];
  dims: TableDims;
  instant: boolean;
  cycle: number;
  onOwnCards: (cards: [Card, Card] | null) => void;
}) {
  const cards = useCardAssets();
  const chips = useChipAssets();
  const y = dims.height + 0.003;
  const deal = useMemo(() => buildDemoDeal(occupied.length ? occupied : [0], mulberry32((Date.now() + cycle * 7919) >>> 0)), [occupied, cycle]);
  const start = useRef<number | null>(null);
  const revealed = useRef(false);

  const actors = useMemo<Actor[]>(() => {
    const shoe = new THREE.Vector3(0, y + 0.02, -dims.rz * 0.35);
    const list: Actor[] = [];
    for (const ev of deal.events) {
      if (ev.kind === "hole") {
        const s = seats[ev.seat]!;
        const tangentX = Math.cos(s.yaw), tangentZ = -Math.sin(s.yaw);
        const off = (ev.card === 0 ? -0.5 : 0.5) * CARD_W * 1.1;
        const own = ev.seat === 0;
        const reveal = deal.events.find((e) => e.kind === "reveal-own")!.t;
        list.push({
          card: deal.holes.get(ev.seat)![ev.card],
          from: shoe.clone(),
          to: new THREE.Vector3(s.cardX + tangentX * off, y + ev.card * 0.0006, s.cardZ + tangentZ * off),
          yaw: s.yaw,
          dealAt: ev.t,
          flipAt: own ? reveal : null,
        });
      } else if (ev.kind === "board") {
        list.push({
          card: deal.board[ev.index]!,
          from: shoe.clone(),
          to: new THREE.Vector3((ev.index - 2) * CARD_W * 1.18, y, 0.02),
          yaw: 0,
          dealAt: ev.t - 0.45,
          flipAt: ev.t,
        });
      }
    }
    return list;
  }, [deal, seats, dims.rz, y]);

  const groups = useRef<Array<THREE.Group | null>>([]);
  const flips = useRef<Array<THREE.Group | null>>([]);
  const bets = useRef<Array<THREE.Group | null>>([]);
  const betAt = deal.events.find((e) => e.kind === "bets")!.t;
  const collectAt = deal.events.find((e) => e.kind === "collect")!.t;
  const betAmounts = useMemo(() => {
    const r = mulberry32(cycle + 17);
    return occupied.map(() => [25, 50, 75, 100, 150, 250][Math.floor(r() * 6)]!);
  }, [occupied, cycle]);
  const pot = new THREE.Vector3(0, y, dims.rz * 0.32);

  useEffect(() => {
    start.current = null;
    revealed.current = false;
    onOwnCards(null);
    return () => onOwnCards(null);
  }, [deal, onOwnCards]);

  useFrame((state) => {
    if (start.current === null) start.current = state.clock.elapsedTime;
    const now = instant ? deal.duration : state.clock.elapsedTime - start.current;
    actors.forEach((a, i) => {
      const g = groups.current[i];
      const f = flips.current[i];
      if (!g || !f) return;
      const k = ease((now - a.dealAt) / 0.4);
      g.visible = now >= a.dealAt;
      g.position.lerpVectors(a.from, a.to, k);
      g.position.y += Math.sin(k * Math.PI) * 0.06;
      g.rotation.y = a.yaw * k + (1 - k) * 2.5;
      const flip = a.flipAt === null ? 0 : ease((now - a.flipAt) / 0.3);
      f.rotation.y = Math.PI * (1 - flip); // starts face down
    });
    if (!revealed.current && now >= deal.events.find((e) => e.kind === "reveal-own")!.t) {
      revealed.current = true;
      const own = deal.holes.get(0);
      if (own) onOwnCards(own);
    }
    occupied.forEach((seatIdx, i) => {
      const g = bets.current[i];
      const s = seats[seatIdx];
      if (!g || !s) return;
      g.visible = now >= betAt;
      const k = ease((now - collectAt) / 0.6);
      g.position.set(s.betX + (pot.x - s.betX) * k, y, s.betZ + (pot.z - s.betZ) * k);
      g.scale.setScalar(now < betAt + 0.25 ? Math.max(0.01, (now - betAt) / 0.25) : 1);
    });
  });

  const dealerSeat = seats[occupied[occupied.length - 1] ?? 0]!;
  return (
    <group>
      {actors.map((a, i) => (
        <group key={i} ref={(el) => { groups.current[i] = el; }} visible={false}>
          <CardMesh assets={cards} card={a.card} flipRef={(el: THREE.Group | null) => { flips.current[i] = el; }} />
        </group>
      ))}
      {occupied.map((s, i) => (
        <group key={s} ref={(el) => { bets.current[i] = el; }} visible={false}>
          <ChipPile assets={chips} amount={betAmounts[i]!} />
        </group>
      ))}
      <group position={[dealerSeat.betX * 0.9 + 0.12, y + 0.005, dealerSeat.betZ * 0.9]}>
        <DealerButton />
      </group>
      <SceneLabel position={[0, y + 0.02, -dims.rz * 0.55]} zIndexRange={[10, 0]}>
        <span className="whitespace-nowrap rounded-full border border-champagne/40 bg-obsidian/80 px-3 py-1 text-[11px] text-champagne">
          {t("table.demoLabel")}
        </span>
      </SceneLabel>
    </group>
  );
}
