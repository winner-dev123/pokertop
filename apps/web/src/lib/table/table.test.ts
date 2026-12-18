import { describe, expect, it } from "vitest";
import { mulberry32 } from "../rng";
import { cameraShot, CAMERA_MODES } from "./camera";
import { CHIP_SET, breakdownChips, stackChips } from "./chips";
import { seatForSlot, seatLayout, tableDims } from "./seats";

describe("seat layout", () => {
  it.each([6, 9] as const)("places %i seats around the table, all facing the center", (n) => {
    const seats = seatLayout(n);
    expect(seats).toHaveLength(n);
    expect(seats[0]!.z).toBeGreaterThan(0); // seat 0 nearest the default camera
    for (const s of seats) {
      // Forward (+Z rotated by yaw) must point at the table center.
      const fx = Math.sin(s.yaw), fz = Math.cos(s.yaw);
      const len = Math.hypot(s.x, s.z);
      expect(fx * (-s.x / len) + fz * (-s.z / len)).toBeCloseTo(1, 5);
    }
  });

  it("rotates server slots so the local player sits at seat 0", () => {
    expect(seatForSlot(4, 4, 6)).toBe(0);
    expect(seatForSlot(5, 4, 6)).toBe(1);
    expect(seatForSlot(0, 4, 6)).toBe(2);
    expect(seatForSlot(3, null, 9)).toBe(3);
  });
});

describe("camera shots", () => {
  it("produces finite shots for every mode and falls back when no focus seat", () => {
    const dims = tableDims(6);
    const seats = seatLayout(6, dims);
    for (const m of CAMERA_MODES) {
      const s = cameraShot(m, seats, dims, 0, 2);
      expect([...s.position, ...s.target].every(Number.isFinite)).toBe(true);
    }
    expect(cameraShot("focus", seats, dims, 0, null)).toEqual(cameraShot("cinematic", seats, dims));
    const focus = cameraShot("focus", seats, dims, 0, 3);
    expect(focus.target[0]).toBeCloseTo(seats[3]!.x);
  });
});

describe("chips", () => {
  it("breaks amounts down greedily and exactly", () => {
    const parts = breakdownChips(1786);
    expect(parts.reduce((sum, p) => sum + p.denom.value * p.count, 0)).toBe(1786);
    expect(parts[0]!.denom.value).toBe(1000);
  });
  it("stacks at most N chips per stack", () => {
    const placements = stackChips(37, 5, CHIP_SET);
    const perStack = new Map<number, number>();
    for (const p of placements) perStack.set(p.stack, (perStack.get(p.stack) ?? 0) + 1);
    expect(Math.max(...perStack.values())).toBeLessThanOrEqual(5);
  });
});

describe("play cards", () => {
  it("converts engine cards to renderer cards", async () => {
    const { toCard } = await import("../play/cards");
    expect(toCard("Th")).toEqual({ rank: "10", suit: "h" });
    expect(toCard("As")).toEqual({ rank: "A", suit: "s" });
    expect(toCard("2c")).toEqual({ rank: "2", suit: "c" });
  });
});

describe("cinematic camera", () => {
  it("sits behind the local player's seat", () => {
    const dims = tableDims(6);
    const seats = seatLayout(6, dims);
    for (const s of seats) {
      const shot = cameraShot("cinematic", seats, dims, s.index);
      // Camera is on the same side of the table as the seat, further out.
      expect(shot.position[0] * s.x + shot.position[2] * s.z).toBeGreaterThan(0);
      expect(Math.hypot(shot.position[0], shot.position[2])).toBeGreaterThan(Math.hypot(s.x, s.z));
    }
  });
});
