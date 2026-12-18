import type { INestApplication } from "@nestjs/common";
import {
  AnimationState, createBlendshapeVector, decodeAnimationFrame, encodeAnimationFrame,
  type ServerControlMessage, TrackingStatus,
} from "@pokertop/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { guest, resetDatabase, startApp, TEST_DB } from "./helpers.js";

if (!TEST_DB) console.warn("[skip] TEST_DATABASE_URL not set — realtime integration tests skipped");

class Client {
  readonly ws: WebSocket;
  readonly control: ServerControlMessage[] = [];
  readonly frames: ReturnType<typeof decodeAnimationFrame>[] = [];
  closed: { code: number; reason: string } | null = null;
  private seq = 0;

  constructor(url: string) {
    this.ws = new WebSocket(url);
    this.ws.on("message", (d, bin) => {
      if (bin) this.frames.push(decodeAnimationFrame(d as Buffer));
      else this.control.push(JSON.parse(d.toString()));
    });
    this.ws.on("close", (code, reason) => (this.closed = { code, reason: reason.toString() }));
  }
  open() {
    return new Promise<void>((res, rej) => { this.ws.once("open", () => res()); this.ws.once("error", rej); });
  }
  sendJson(m: unknown) { this.ws.send(JSON.stringify(m)); }
  sendFrame(slot = 0, seq = ++this.seq) {
    const blendshapes = createBlendshapeVector();
    blendshapes[17] = 0.6; // jawOpen
    this.ws.send(encodeAnimationFrame({
      version: 1, playerSlot: slot, seq, timestamp: Date.now(), tracking: TrackingStatus.Tracking,
      state: AnimationState.Idle, headRotation: [0, 0, 0, 1], eye: null, blendshapes,
    }));
  }
  async waitFor<T extends ServerControlMessage["type"]>(type: T, timeout = 3000) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      const hit = this.control.find((m) => m.type === type);
      if (hit) return hit as Extract<ServerControlMessage, { type: T }>;
      await sleep(10);
    }
    throw new Error(`timeout waiting for ${type}; got ${JSON.stringify(this.control)}`);
  }
  close() { this.ws.close(); }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe.skipIf(!TEST_DB)("Realtime avatar animation relay", () => {
  let app: INestApplication;
  let base: string;
  let wsUrl: string;
  const clients: Client[] = [];
  const client = async () => { const c = new Client(wsUrl); clients.push(c); await c.open(); return c; };

  beforeAll(async () => {
    await resetDatabase();
    ({ app, base, ws: wsUrl } = await startApp());
  });
  afterAll(async () => { clients.forEach((c) => c.close()); await app?.close(); });

  async function seatedPlayer(roomId = "sandbox-manhattan-6") {
    const g = await guest(base);
    const c = await client();
    c.sendJson({ type: "auth", token: g.token });
    await c.waitFor("welcome");
    c.sendJson({ type: "join", roomId });
    const joined = await c.waitFor("joined");
    return { c, g, slot: joined.slot };
  }

  it("rejects invalid tokens", async () => {
    const c = await client();
    c.sendJson({ type: "auth", token: "garbage" });
    await sleep(200);
    expect(c.closed?.code).toBe(4401);
  });

  it("relays frames to the room and stamps the authenticated sender's slot (anti-spoofing)", async () => {
    const a = await seatedPlayer();
    const b = await seatedPlayer();
    expect(a.slot).not.toBe(b.slot);
    a.c.sendFrame(b.slot); // try to impersonate B's slot
    await sleep(150);
    expect(b.c.frames.length).toBe(1);
    expect(b.c.frames[0]!.playerSlot).toBe(a.slot);
    expect(b.c.frames[0]!.blendshapes[17]).toBeCloseTo(0.6, 2);
    expect(a.c.frames.length).toBe(0); // no echo to sender
    const roster = b.c.control.filter((m) => m.type === "roster").at(-1) as Extract<ServerControlMessage, { type: "roster" }>;
    expect(roster.members.map((m) => m.slot).sort()).toEqual([a.slot, b.slot].sort());
  });

  it("drops stale/duplicate sequence numbers and malformed frames", async () => {
    const a = await seatedPlayer("sandbox-underground-6");
    const b = await seatedPlayer("sandbox-underground-6");
    a.c.sendFrame(0, 10);
    a.c.sendFrame(0, 9); // stale
    a.c.sendFrame(0, 10); // duplicate
    a.c.ws.send(Buffer.alloc(81)); // version 0 → invalid
    a.c.sendFrame(0, 11);
    await sleep(150);
    expect(b.c.frames.map((f) => f.seq)).toEqual([1, 2]); // re-sequenced by server
  });

  it("rate-limits floods", async () => {
    const a = await seatedPlayer("sandbox-tokyo-6");
    const b = await seatedPlayer("sandbox-tokyo-6");
    for (let i = 1; i <= 200; i++) a.c.sendFrame(0, i);
    await sleep(300);
    expect(b.c.frames.length).toBeLessThan(40);
    expect(b.c.frames.length).toBeGreaterThan(0);
  });

  it("standardized-expression rooms never share face data with other players", async () => {
    const a = await seatedPlayer("sandbox-championship-9");
    const b = await seatedPlayer("sandbox-championship-9");
    a.c.sendFrame();
    await sleep(150);
    expect(b.c.frames.length).toBe(0);
    const joined = await a.c.waitFor("joined");
    expect(joined.facialTrackingAllowed).toBe(false);
  });

  it("sharing toggle stops relaying to others", async () => {
    const a = await seatedPlayer("sandbox-manhattan-9");
    const b = await seatedPlayer("sandbox-manhattan-9");
    a.c.sendJson({ type: "sharing", enabled: false });
    await sleep(50);
    a.c.sendFrame();
    await sleep(150);
    expect(b.c.frames.length).toBe(0);
  });

  it("paired phone: single-use token, frames drive the owner's avatar, revocable", async () => {
    const owner = await seatedPlayer();
    const pr = await fetch(`${base}/pairing`, { method: "POST", headers: { authorization: `Bearer ${owner.g.token}` } });
    expect(pr.status).toBe(201);
    const { pairingToken, captureUrl } = (await pr.json()) as { pairingToken: string; captureUrl: string };
    expect(captureUrl).toContain(pairingToken);

    const phone = await client();
    phone.sendJson({ type: "pair", pairingToken });
    expect((await phone.waitFor("welcome")).role).toBe("capture-device");

    const reuse = await client();
    reuse.sendJson({ type: "pair", pairingToken });
    await sleep(200);
    expect(reuse.closed?.code).toBe(4401); // single use

    // A device can't join rooms or act as a player.
    phone.sendJson({ type: "join", roomId: "sandbox-manhattan-6" });
    expect((await phone.waitFor("error")).code).toBe("forbidden");

    phone.sendFrame(7);
    await sleep(150);
    expect(owner.c.frames.at(-1)?.playerSlot).toBe(owner.slot);

    const rv = await fetch(`${base}/pairing/devices`, { method: "DELETE", headers: { authorization: `Bearer ${owner.g.token}` } });
    expect(((await rv.json()) as any).revoked).toBe(1);
    await sleep(150);
    expect(phone.closed?.code).toBe(4403);
  });

  it("frees the seat and updates the roster on disconnect", async () => {
    const a = await seatedPlayer("sandbox-tokyo-6");
    const b = await seatedPlayer("sandbox-tokyo-6");
    a.c.close();
    await sleep(200);
    const last = b.c.control.filter((m) => m.type === "roster").at(-1) as Extract<ServerControlMessage, { type: "roster" }>;
    expect(last.members.some((m) => m.playerId === a.g.player.id)).toBe(false);
    const rooms = (await (await fetch(`${base}/rooms`)).json()) as { id: string; players: number }[];
    expect(rooms.find((r) => r.id === "sandbox-tokyo-6")!.players).toBe(last.members.length);
  });
});
