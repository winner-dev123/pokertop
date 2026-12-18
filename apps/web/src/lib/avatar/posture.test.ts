import { describe, expect, it } from "vitest";
import { mulberry32 } from "../rng";
import { MORALE_STAND, type Posture, type PostureCues, PostureDirector } from "./posture";

const idle: PostureCues = { toAct: false, won: 0, stack: 5000, folded: false, sittingOut: false };
const DT = 1 / 30;

function run(d: PostureDirector, seconds: number, cues: PostureCues | null, each?: (p: Posture, t: number) => void): Posture {
  let p = d.cur;
  for (let t = 0; t < seconds; t += DT) {
    p = d.update(DT, cues);
    each?.(p, t);
  }
  return p;
}

describe("PostureDirector", () => {
  it("varies the seated pose and crosses/uncrosses the legs over time", () => {
    const d = new PostureDirector(mulberry32(7));
    const leans = new Set<number>();
    let crossed = false, uncrossedAgain = false, knees = false, lap = false;
    run(d, 240, idle, (p) => {
      leans.add(Math.round(p.lean * 20));
      if (Math.abs(p.cross) > 0.95) crossed = true;
      if (crossed && p.cross === 0) uncrossedAgain = true;
      if (p.knees > 0.9) knees = true;
      if (p.lap > 0.9) lap = true;
    });
    expect(leans.size).toBeGreaterThanOrEqual(4); // forward, upright, back and in between
    expect(crossed && uncrossedAgain).toBe(true);
    expect(knees || lap).toBe(true);
  });

  it("sits up straight with hands on the table on its turn, even when leaning back", () => {
    const d = new PostureDirector(mulberry32(3));
    // Wait until it leans back into the chair.
    let t = 0;
    while (d.cur.lean > -0.15 && t < 600) { d.update(DT, idle); t += DT; }
    expect(d.cur.lean).toBeLessThan(-0.15);
    const p = run(d, 2.5, { ...idle, toAct: true });
    expect(p.lean).toBeGreaterThan(0.08);
    expect(p.lean).toBeLessThan(0.16);
    expect(p.table).toBeGreaterThan(0.95);
  });

  it("stands up and cheers after a big win, then sits back down", () => {
    const d = new PostureDirector(mulberry32(11));
    run(d, 5, idle);
    let maxStand = 0, maxCheer = 0;
    run(d, 8, { ...idle, won: 4000, stack: 9000 }, (p) => { maxStand = Math.max(maxStand, p.stand); maxCheer = Math.max(maxCheer, p.cheer); });
    expect(d.morale).toBeGreaterThanOrEqual(MORALE_STAND - 0.05);
    expect(maxStand).toBeGreaterThan(0.9);
    expect(maxCheer).toBeGreaterThan(0.8);
    const after = run(d, 6, { ...idle, stack: 9000 });
    expect(after.stand).toBeLessThan(0.05);
  });

  it("uncrosses its legs before standing", () => {
    const d = new PostureDirector(mulberry32(5));
    while (Math.abs(d.cur.cross) < 0.95) d.update(DT, idle);
    let maxStand = 0;
    run(d, 8, { ...idle, won: 6000, stack: 11000 }, (p) => {
      if (p.stand > 0.2) expect(Math.abs(p.cross)).toBeLessThan(0.15);
      maxStand = Math.max(maxStand, p.stand);
    });
    expect(maxStand).toBeGreaterThan(0.9);
  });

  it("stays seated after a small win, and a new turn cuts a celebration short", () => {
    const d = new PostureDirector(mulberry32(2));
    let maxStand = 0;
    run(d, 6, { ...idle, won: 100, stack: 5100 }, (p) => { maxStand = Math.max(maxStand, p.stand); });
    expect(maxStand).toBeLessThan(0.05);

    const e = new PostureDirector(mulberry32(2));
    run(e, 2.5, { ...idle, won: 5000, stack: 10000 });
    const p = run(e, 3, { ...idle, stack: 10000, toAct: true });
    expect(p.stand).toBeLessThan(0.05);
    expect(p.table).toBeGreaterThan(0.9);
  });

  it("losing chips lowers morale", () => {
    const d = new PostureDirector(mulberry32(9));
    run(d, 1, idle);
    const before = d.morale;
    run(d, 1, { ...idle, stack: 2500 });
    expect(d.morale).toBeLessThan(before);
  });

  it("never crosses the legs in a gown", () => {
    const d = new PostureDirector(mulberry32(7), false);
    run(d, 240, idle, (p) => expect(p.cross).toBe(0));
  });
});
