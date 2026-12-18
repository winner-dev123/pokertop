import { BLENDSHAPE_INDEX as I, TrackingStatus } from "@pokertop/shared";
import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { quatAngle, quatFromColumnMajorMatrix } from "../math/quat";
import { NeutralCalibration, applyGainAndDeadZone } from "./calibration";
import { FacePipeline, oneEuroFromSmoothing } from "./pipeline";

const named = (o: Record<string, number>) => Object.entries(o).map(([categoryName, score]) => ({ categoryName, score }));
const matrixFor = (q: THREE.Quaternion) => new THREE.Matrix4().compose(new THREE.Vector3(1, 2, -40), q, new THREE.Vector3(1, 1, 1)).elements;

describe("NeutralCalibration", () => {
  it("subtracts the resting baseline and rescales the remaining range", () => {
    const c = new NeutralCalibration();
    c.begin(0, 100);
    const rest = new Float32Array(52);
    rest[I.eyeBlinkLeft] = 0.2;
    rest[I.mouthSmileLeft] = 0.1;
    let done = false;
    for (let t = 0; t <= 120; t += 20) done = c.addSample(rest, null, t) || done;
    expect(done).toBe(true);
    expect(c.calibrated).toBe(true);
    const out = new Float32Array(52);
    const raw = new Float32Array(52);
    raw[I.eyeBlinkLeft] = 0.2; // neutral → 0
    raw[I.mouthSmileLeft] = 1; // full → still 1
    raw[I.jawOpen] = 0.5; // uncalibrated channel unchanged
    c.apply(raw, out);
    expect(out[I.eyeBlinkLeft]).toBeCloseTo(0);
    expect(out[I.mouthSmileLeft]).toBeCloseTo(1);
    expect(out[I.jawOpen]).toBeCloseTo(0.5);
    raw[I.eyeBlinkLeft] = 0.6; // halfway between 0.2 and 1
    c.apply(raw, out);
    expect(out[I.eyeBlinkLeft]).toBeCloseTo(0.5);
  });

  it("makes the resting head pose the new identity", () => {
    const c = new NeutralCalibration();
    const rest = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.25, -0.1, 0));
    const q = quatFromColumnMajorMatrix(matrixFor(rest));
    c.begin(0, 50);
    for (let t = 0; t <= 100; t += 10) c.addSample(new Float32Array(52), q, t);
    const rel: [number, number, number, number] = [0, 0, 0, 1];
    c.applyHead(q, rel);
    expect(quatAngle(rel, [0, 0, 0, 1])).toBeLessThan(1e-3);
  });

  it("applies gain then dead zone", () => {
    const v = new Float32Array([0.02, 0.5, 0.9]);
    applyGainAndDeadZone(v, 2, 0.1);
    expect(v[0]).toBe(0); // 0.04 inside dead zone
    expect(v[1]).toBeCloseTo(1); // 1.0 clamps
    expect(v[2]).toBeCloseTo(1);
    const w = new Float32Array([0.55]);
    applyGainAndDeadZone(w, 1, 0.1);
    expect(w[0]).toBeCloseTo(0.5);
  });
});

describe("quatFromColumnMajorMatrix", () => {
  it("matches three.js decomposition, ignoring translation and scale", () => {
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.3, -0.7, 0.2, "YXZ"));
    const m = new THREE.Matrix4().compose(new THREE.Vector3(3, -2, -50), q, new THREE.Vector3(2, 2, 2));
    const ours = quatFromColumnMajorMatrix(m.elements);
    expect(quatAngle(ours, [q.x, q.y, q.z, q.w])).toBeLessThan(1e-5);
  });
});

describe("FacePipeline", () => {
  it("reports Lost after consecutive misses and recovers on the next detection", () => {
    const p = new FacePipeline({ sensitivity: 1, smoothing: 0.5, deadZone: 0 }, 3);
    let t = 0;
    const hit = () => p.process({ t: (t += 33), categories: named({ jawOpen: 0.6 }), matrix: matrixFor(new THREE.Quaternion()) });
    const miss = () => p.process({ t: (t += 33), categories: null, matrix: null });
    expect(hit().status).toBe(TrackingStatus.Tracking);
    miss();
    miss();
    expect(p.result.status).toBe(TrackingStatus.Tracking);
    expect(miss().status).toBe(TrackingStatus.Lost);
    expect(hit().status).toBe(TrackingStatus.Tracking);
  });

  it("converges on a held expression and rotates the head relative to neutral", () => {
    const p = new FacePipeline({ sensitivity: 1, smoothing: 0.3, deadZone: 0 });
    let t = 0;
    p.calibrate(0, 200);
    for (let i = 0; i < 10; i++) p.process({ t: (t += 33), categories: named({ eyeBlinkLeft: 0.1 }), matrix: matrixFor(new THREE.Quaternion()) });
    const turned = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0.4);
    let r = p.result;
    for (let i = 0; i < 40; i++) r = p.process({ t: (t += 33), categories: named({ eyeBlinkLeft: 0.1, jawOpen: 0.8 }), matrix: matrixFor(turned) });
    expect(r.blendshapes[I.jawOpen]).toBeGreaterThan(0.75);
    expect(r.blendshapes[I.eyeBlinkLeft]).toBeLessThan(0.05); // baseline removed
    expect(quatAngle(r.head, [turned.x, turned.y, turned.z, turned.w])).toBeLessThan(0.02);
  });

  it("maps smoothing to One Euro parameters monotonically", () => {
    expect(oneEuroFromSmoothing(1).minCutoff).toBeLessThan(oneEuroFromSmoothing(0).minCutoff);
  });
});
