import { TrackingStatus } from "@pokertop/shared";
import { describe, expect, it } from "vitest";
import { realtimeUrl } from "../config";
import { FrameSendPolicy, backoffDelay } from "./frameSender";

describe("FrameSendPolicy", () => {
  const q: [number, number, number, number] = [0, 0, 0, 1];
  it("rate-limits to ~25 Hz, skips unchanged frames and sends a keepalive each second", () => {
    const p = new FrameSendPolicy();
    const bs = new Float32Array(52);
    let sent = 0;
    for (let t = 0; t <= 3000; t += 10) {
      if (p.shouldSend(t, bs, q, TrackingStatus.Tracking)) {
        p.markSent(t, bs, q, TrackingStatus.Tracking);
        sent++;
      }
    }
    // First frame + one keepalive per second.
    expect(sent).toBe(4);
  });

  it("sends changed frames at no more than 25 Hz", () => {
    const p = new FrameSendPolicy();
    const bs = new Float32Array(52);
    let sent = 0;
    for (let t = 0; t < 1000; t += 10) {
      bs[0] = t / 1000; // keeps changing
      if (p.shouldSend(t, bs, q, TrackingStatus.Tracking)) {
        p.markSent(t, bs, q, TrackingStatus.Tracking);
        sent++;
      }
    }
    expect(sent).toBeGreaterThanOrEqual(24);
    expect(sent).toBeLessThanOrEqual(26);
  });

  it("sends immediately on a status change", () => {
    const p = new FrameSendPolicy();
    const bs = new Float32Array(52);
    p.markSent(0, bs, q, TrackingStatus.Tracking);
    expect(p.shouldSend(50, bs, q, TrackingStatus.Tracking)).toBe(false);
    expect(p.shouldSend(50, bs, q, TrackingStatus.Lost)).toBe(true);
  });
});

describe("reconnect backoff", () => {
  it("grows exponentially up to a cap", () => {
    const max = () => 1;
    expect(backoffDelay(0, max)).toBe(500);
    expect(backoffDelay(3, max)).toBe(4000);
    expect(backoffDelay(30, max)).toBe(15000);
    expect(backoffDelay(5, () => 0)).toBe(250);
  });
});

describe("realtimeUrl", () => {
  it("derives ws(s) from the API base", () => {
    expect(realtimeUrl("http://localhost:4000")).toBe("ws://localhost:4000/realtime");
    expect(realtimeUrl("https://api.pokertop.example")).toBe("wss://api.pokertop.example/realtime");
  });
});
