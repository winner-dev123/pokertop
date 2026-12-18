"use client";
import type { PokerTableView } from "@pokertop/shared";
import { useFrame } from "@react-three/fiber";
import { useMemo, useRef } from "react";
import * as THREE from "three";
import { SceneLabel } from "@/components/three/SceneLabel";
import { t } from "@/i18n";
import type { Card } from "@/lib/cards/deck";
import { formatChips, toCard } from "@/lib/play/cards";
import type { SeatPose, TableDims } from "@/lib/table/seats";
import { CARD_W, CardAssets, CardMesh, ChipAssets, ChipPile, DealerButton, useCardAssets, useChipAssets } from "./TableObjects";

const ease = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : 1 - Math.pow(1 - x, 3));

/**
 * A card that flies from the dealer shoe to its spot when it mounts, and flips whenever `faceUp`
 * changes (e.g. hole cards turned over at showdown).
 */
function FlyCard({ assets, card, faceUp, from, to, yaw, delay, instant }: {
  assets: CardAssets;
  card: Card | null;
  faceUp: boolean;
  from: THREE.Vector3;
  to: THREE.Vector3;
  yaw: number;
  delay: number;
  instant: boolean;
}) {
  const group = useRef<THREE.Group>(null);
  const flip = useRef<THREE.Group>(null);
  const born = useRef<number | null>(null);
  const flipK = useRef(faceUp ? 1 : 0);
  useFrame((state, dt) => {
    const g = group.current;
    const f = flip.current;
    if (!g || !f) return;
    if (born.current === null) born.current = state.clock.elapsedTime;
    const k = instant ? 1 : ease((state.clock.elapsedTime - born.current - delay) / 0.42);
    g.visible = k > 0;
    g.position.lerpVectors(from, to, k);
    g.position.y += Math.sin(k * Math.PI) * 0.06;
    g.rotation.y = yaw * k + (1 - k) * 2.5;
    const want = faceUp && card ? 1 : 0;
    flipK.current = instant ? want : flipK.current + Math.sign(want - flipK.current) * Math.min(Math.abs(want - flipK.current), dt / 0.3);
    f.rotation.y = Math.PI * (1 - ease(flipK.current));
  });
  return (
    <group ref={group} visible={false}>
      <CardMesh assets={assets} card={card} flipRef={flip} />
    </group>
  );
}

/** Chips that slide in from the player's stack edge when they appear. */
function BetChips({ assets, amount, at, from, instant }: {
  assets: ChipAssets; amount: number; at: THREE.Vector3; from: THREE.Vector3; instant: boolean;
}) {
  const g = useRef<THREE.Group>(null);
  const born = useRef<number | null>(null);
  useFrame((state) => {
    if (!g.current) return;
    if (born.current === null) born.current = state.clock.elapsedTime;
    const k = instant ? 1 : ease((state.clock.elapsedTime - born.current) / 0.35);
    g.current.position.lerpVectors(from, at, k);
  });
  return (
    <group ref={g}>
      <ChipPile assets={assets} amount={amount} />
    </group>
  );
}

/**
 * The real hand on the felt, rendered from the server's table view: hole cards (yours face up,
 * others face down until shown), the board, bets in front of each seat, the pot and the button.
 */
export function LiveTable({ view, seats, dims, instant }: {
  view: PokerTableView;
  seats: readonly SeatPose[];
  dims: TableDims;
  instant: boolean;
}) {
  const cards = useCardAssets();
  const chips = useChipAssets();
  const y = dims.height + 0.003;
  const shoe = useMemo(() => new THREE.Vector3(0, y + 0.02, -dims.rz * 0.35), [y, dims.rz]);
  const hand = view.handNumber;

  const holes = useMemo(() => {
    const list: Array<{ key: string; card: Card | null; faceUp: boolean; to: THREE.Vector3; yaw: number; delay: number }> = [];
    let order = 0;
    for (const s of view.seats) {
      if (!s || !s.inHand || !s.hasCards || (s.folded && !s.revealed)) continue;
      const pose = seats[s.seatIndex];
      if (!pose) continue;
      const tx = Math.cos(pose.yaw), tz = -Math.sin(pose.yaw);
      const mine = s.seatIndex === view.viewerSeat;
      for (let k = 0; k < 2; k++) {
        const off = (k === 0 ? -0.5 : 0.5) * CARD_W * 1.1;
        const c = s.holeCards?.[k];
        list.push({
          key: `h${hand}-${s.seatIndex}-${k}`,
          card: c ? toCard(c) : null,
          faceUp: !!c && (mine || s.revealed),
          to: new THREE.Vector3(pose.cardX + tx * off, y + k * 0.0006, pose.cardZ + tz * off),
          yaw: pose.yaw,
          delay: (order + k * view.seats.length) * 0.07,
        });
      }
      order++;
    }
    return list;
  }, [view.seats, view.viewerSeat, seats, hand, y]);

  const board = useMemo(
    () => view.board.map((c, i) => ({
      key: `b${hand}-${i}`,
      card: toCard(c),
      to: new THREE.Vector3((i - 2) * CARD_W * 1.18, y, 0.02),
      delay: i < 3 ? i * 0.12 : 0,
    })),
    [view.board, hand, y],
  );

  const bets = view.seats
    .filter((s) => s && s.committedStreet > 0)
    .map((s) => {
      const pose = seats[s!.seatIndex]!;
      return {
        seat: s!.seatIndex,
        amount: s!.committedStreet,
        at: new THREE.Vector3(pose.betX, y, pose.betZ),
        from: new THREE.Vector3(pose.betX * 1.25, y, pose.betZ * 1.25),
      };
    });
  const collected = view.pots.reduce((a, p) => a + p.amount, 0);
  const potAt = new THREE.Vector3(0, y, dims.rz * 0.3);
  const button = view.buttonSeat !== null ? seats[view.buttonSeat] : undefined;

  return (
    <group>
      {holes.map((h) => (
        <FlyCard key={h.key} assets={cards} card={h.card} faceUp={h.faceUp} from={shoe} to={h.to} yaw={h.yaw} delay={h.delay} instant={instant} />
      ))}
      {board.map((b) => (
        <FlyCard key={b.key} assets={cards} card={b.card} faceUp from={shoe} to={b.to} yaw={0} delay={b.delay} instant={instant} />
      ))}
      {bets.map((b) => (
        <BetChips key={`${hand}-${b.seat}`} assets={chips} amount={b.amount} at={b.at} from={b.from} instant={instant} />
      ))}
      {collected > 0 && (
        <group position={potAt}>
          <ChipPile assets={chips} amount={collected} />
        </group>
      )}
      {view.potTotal > 0 && (
        <SceneLabel position={[potAt.x, y + 0.09, potAt.z]} distanceFactor={6} zIndexRange={[15, 0]}>
          <span className="whitespace-nowrap rounded-full border border-champagne/40 bg-obsidian/80 px-2.5 py-0.5 font-mono text-[11px] text-champagne">
            {t("table.pot")} {formatChips(view.potTotal)}
          </span>
        </SceneLabel>
      )}
      {button && (
        <group position={[button.betX * 0.86 + 0.1 * Math.cos(button.yaw), y + 0.005, button.betZ * 0.86 - 0.1 * Math.sin(button.yaw)]}>
          <DealerButton />
        </group>
      )}
    </group>
  );
}
