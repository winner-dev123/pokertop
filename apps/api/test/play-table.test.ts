import type { INestApplication } from "@nestjs/common";
import type { PlayChipBalance, PlayTableResponse } from "@pokertop/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { IDLE_STAND_UP_MS, PLAY_CHIPS_START, PlayTableService } from "../src/poker/play-table.service.js";
import { guest, resetDatabase, startApp, TEST_DB } from "./helpers.js";

if (!TEST_DB) console.warn("[skip] TEST_DATABASE_URL not set — play table integration tests skipped");

describe.skipIf(!TEST_DB)("Play-chip Hold'em tables", () => {
  let app: INestApplication;
  let base: string;
  let t = Date.now();

  beforeAll(async () => {
    await resetDatabase();
    ({ app, base } = await startApp());
    app.get(PlayTableService).now = () => t;
  });
  afterAll(async () => { await app?.close(); });

  const call = async <T = PlayTableResponse>(method: string, path: string, token?: string, body?: unknown) => {
    const r = await fetch(`${base}${path}`, {
      method,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: r.status, body: (await r.json()) as T };
  };
  const view = (room: string, token?: string) => call("GET", `/play/tables/${room}`, token).then((r) => {
    if (r.status !== 200) throw new Error(`view ${r.status}: ${JSON.stringify(r.body)}`);
    return r.body;
  });
  const seated = (v: PlayTableResponse) => v.view.seats.filter(Boolean);
  const freeSeat = (v: PlayTableResponse) => v.view.seats.findIndex((s) => s === null);

  /** Let time pass (bots act, hands get dealt) while the given player keeps the table open. */
  async function pass(room: string, ms: number, token?: string, step = 1_000) {
    let v = await view(room, token);
    for (let done = 0; done < ms; done += step) {
      t += step;
      v = await view(room, token);
    }
    return v;
  }

  it("creates the table on first look, with bots seated and one chair free", async () => {
    const v = await view("sandbox-manhattan-6");
    expect(v.view.config.maxSeats).toBe(6);
    expect(seated(v).length).toBe(5);
    expect(seated(v).every((s) => s!.isBot)).toBe(true);
    expect(v.view.handInProgress).toBe(false); // bots never play among themselves
    expect(v.playChips).toBeNull();
    expect(v.stakes).toMatchObject({ smallBlind: 25, bigBlind: 50, minBuyIn: 1_000, maxBuyIn: 5_000 });
    // The undealt deck never leaves the server.
    expect(JSON.stringify(v)).not.toContain("deck");
  });

  it("seats a player with a play-chip buy-in, deals after the entrance, and keeps hole cards private", async () => {
    const room = "sandbox-manhattan-6";
    const me = await guest(base);
    const other = await guest(base);
    const before = await call<PlayChipBalance>("GET", "/play/chips", undefined);
    expect(before.status).toBe(401);
    expect((await call<PlayChipBalance>("GET", "/play/chips", me.token)).body.balance).toBe(PLAY_CHIPS_START);

    const v0 = await view(room, me.token);
    const seat = freeSeat(v0);
    const sat = await call("POST", `/play/tables/${room}/sit`, me.token, { seat, buyIn: 3_000 });
    expect(sat.status).toBe(200);
    expect(sat.body.view.viewerSeat).toBe(seat);
    expect(sat.body.playChips).toBe(PLAY_CHIPS_START - 3_000);
    // A bot made room so a newcomer can still sit.
    expect(seated(sat.body).length).toBe(5);
    expect(sat.body.view.handInProgress).toBe(false); // waiting for the avatar to walk in

    const dealt = await pass(room, 5_000, me.token);
    expect(dealt.view.handInProgress).toBe(true);
    const mine = dealt.view.seats[seat]!;
    expect(mine.holeCards).toHaveLength(2);
    for (const s of dealt.view.seats) if (s && s.seatIndex !== seat && !s.revealed) expect(s.holeCards).toBeNull();

    const spectator = await view(room, other.token);
    expect(spectator.view.viewerSeat).toBeNull();
    expect(spectator.view.seats[seat]!.holeCards).toBeNull();
    expect(spectator.view.seats[seat]!.hasCards).toBe(true);
  });

  it("plays full hands against bots: legal actions, turn order, conservation of the player's chips", async () => {
    const room = "sandbox-tokyo-6";
    const me = await guest(base);
    const v0 = await view(room, me.token);
    const seat = freeSeat(v0);
    await call("POST", `/play/tables/${room}/sit`, me.token, { seat, buyIn: 10_000 });

    let v = await pass(room, 5_000, me.token);
    const startHand = v.view.handNumber;
    let acted = 0;
    let wrongTurnChecked = false;
    for (let i = 0; i < 400 && v.view.handNumber < startHand + 3; i++) {
      const legal = v.view.legalActions;
      if (legal) {
        const action = legal.canCheck ? { kind: "check" } : legal.canCall && legal.callAmount <= 400 ? { kind: "call" } : { kind: "fold" };
        const r = await call("POST", `/play/tables/${room}/act`, me.token, action);
        expect(r.status).toBe(200);
        v = r.body;
        acted++;
      } else {
        if (!wrongTurnChecked && v.view.handInProgress && v.view.toAct !== seat) {
          const r = await call<{ code: string }>("POST", `/play/tables/${room}/act`, me.token, { kind: "fold" });
          expect(r.status).toBe(409);
          expect(r.body.code).toBe("NOT_YOUR_TURN");
          wrongTurnChecked = true;
        }
        t += 1_000;
        v = await view(room, me.token);
      }
    }
    expect(v.view.handNumber).toBeGreaterThanOrEqual(startHand + 3);
    expect(acted).toBeGreaterThan(0);

    // Bad amounts are rejected by the engine, not trusted.
    const bad = await call<{ code: string }>("POST", `/play/tables/${room}/act`, me.token, { kind: "raise", to: 1 });
    expect(bad.status).toBe(409);

    // Leave between hands: the whole stack returns to the play-chip balance.
    while (v.view.handInProgress) {
      const legal = v.view.legalActions;
      if (legal) v = (await call("POST", `/play/tables/${room}/act`, me.token, legal.canCheck ? { kind: "check" } : { kind: "fold" })).body;
      else { t += 1_000; v = await view(room, me.token); }
    }
    const stack = v.view.seats[seat]!.stack;
    const left = await call("POST", `/play/tables/${room}/leave`, me.token);
    expect(left.body.view.viewerSeat).toBeNull();
    expect(left.body.playChips).toBe(PLAY_CHIPS_START - 10_000 + stack);
  });

  it("auto-acts on timeout, sits out after repeated timeouts, and stands up players who leave", async () => {
    const room = "sandbox-underground-6";
    const me = await guest(base);
    const v0 = await view(room, me.token);
    const seat = freeSeat(v0);
    await call("POST", `/play/tables/${room}/sit`, me.token, { seat, buyIn: 8_000 });

    // Never act: the clock acts for us until we're sat out.
    let v = await pass(room, 120_000, me.token, 2_000);
    expect(v.view.seats[seat]!.sittingOut).toBe(true);
    expect(v.view.events.some((e) => e.type === "action" && e.auto === "timeout") || v.view.handInProgress === false).toBe(true);

    const back = await call("POST", `/play/tables/${room}/sit-out`, me.token, { sittingOut: false });
    expect(back.body.view.seats[seat]!.sittingOut).toBe(false);

    // Close the tab (stop polling): stood up and paid out.
    t += IDLE_STAND_UP_MS + 5_000;
    v = await view(room); // anyone looking triggers the catch-up
    expect(v.view.seats.some((s) => s?.playerId === me.player.id && !s.leaving)).toBe(false);
    t += 60_000;
    v = await view(room);
    expect(v.view.seats.some((s) => s?.playerId === me.player.id)).toBe(false);
    const bal = await call<PlayChipBalance>("GET", "/play/chips", me.token);
    expect(bal.body.balance).toBeGreaterThan(PLAY_CHIPS_START - 8_000);
  });

  it("validates buy-ins and balances", async () => {
    const room = "sandbox-manhattan-9";
    const me = await guest(base);
    const v0 = await view(room, me.token);
    expect(seated(v0).length).toBe(8);
    const seat = freeSeat(v0);
    expect((await call("POST", `/play/tables/${room}/sit`, me.token, { seat, buyIn: 10 })).status).toBe(409); // below min
    expect((await call("POST", `/play/tables/${room}/sit`, me.token, { seat, buyIn: "lots" })).status).toBe(400);
    expect((await call("POST", `/play/tables/${room}/sit`, undefined, { seat, buyIn: 5_000 })).status).toBe(401);
    const taken = v0.view.seats.findIndex((s) => s !== null);
    expect((await call("POST", `/play/tables/${room}/sit`, me.token, { seat: taken, buyIn: 5_000 })).status).toBe(409);
    expect((await call("GET", "/play/tables/no-such-room")).status).toBe(404);
    const refill = await call<{ code: string }>("POST", "/play/chips/refill", me.token);
    expect(refill.status).toBe(409);
    expect(refill.body.code).toBe("REFILL_NOT_NEEDED");
  });

  it("lists live seat counts per room", async () => {
    const rooms = (await (await fetch(`${base}/rooms`)).json()) as { id: string; players: number; stakes: { bigBlind: number } }[];
    expect(rooms.find((r) => r.id === "sandbox-manhattan-6")!.players).toBe(5);
    expect(rooms.find((r) => r.id === "sandbox-tokyo-6")!.stakes.bigBlind).toBe(200);
  });
});
