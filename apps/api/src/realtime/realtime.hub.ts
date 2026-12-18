import { randomUUID } from "node:crypto";
import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { Inject, Injectable, Logger, type OnModuleDestroy } from "@nestjs/common";
import {
  ANIMATION_FRAME_BYTES, type ClientControlMessage, decodeAnimationFrame, isSeqNewer, type RosterMember,
  type ServerControlMessage, stampPlayerSlot,
} from "@pokertop/shared";
import { type RawData, WebSocket, WebSocketServer } from "ws";
import { APP_CONFIG, type AppConfig } from "../config/config.js";
import { AuthService } from "../auth/auth.service.js";
import { Database } from "../db/database.js";
import { PairingService } from "../pairing/pairing.service.js";
import { type RoomDefinition, RoomsService } from "../rooms/rooms.service.js";
import { type BusMessage, RealtimeBus } from "./realtime.bus.js";
import { TokenBucket } from "./token-bucket.js";

export const REALTIME_PATH = "/realtime";
/** Slot value stamped on frames delivered to their owner while not seated in a room. */
export const SELF_SLOT = 0xffff;
/** Presence rows not refreshed for this long are ignored and garbage-collected. */
export const PRESENCE_TTL_SEC = 60;
/** Stream slots per room (players at the table plus spectators). */
export const MAX_ROOM_CONNECTIONS = 64;

export const CloseCode = {
  Unauthenticated: 4401,
  Revoked: 4403,
  Replaced: 4409,
  Policy: 1008,
} as const;

const AUTH_TIMEOUT_MS = 5_000;
const HEARTBEAT_MS = 15_000;
const MAX_CONTROL_BYTES = 1024;
const BACKPRESSURE_BYTES = 32 * 1024;
const MAX_INVALID_FRAMES = 20;
// ~30 Hz sustained with a small burst allowance (tracking runs at 20–30 Hz).
const FRAME_RATE = 35;
const FRAME_BURST = 10;

interface Conn {
  id: string;
  ws: WebSocket;
  role: "pending" | "player" | "device";
  playerId?: string;
  nickname?: string;
  roomId?: string;
  slot?: number;
  sharing: boolean;
  lastInSeq: number | null;
  invalidFrames: number;
  bucket: TokenBucket;
  alive: boolean;
  /** Guards against a second auth/pair message racing the async verify. */
  authenticating: boolean;
  /** Serializes join/leave/sharing so presence writes apply in order. */
  chain: Promise<void>;
  closed: boolean;
  dispose: (() => void)[];
}

interface RoomState {
  def: RoomDefinition;
  /** Player connections on THIS instance that are in the room. */
  local: Set<Conn>;
  /** Everyone in the room across all instances (from realtime_presence), by playerId. */
  roster: Map<string, { slot: number; sharing: boolean }>;
  /** Per-slot outgoing sequence, so receivers see one monotonic stream per player. */
  outSeq: Map<number, number>;
  refreshing: Promise<void> | null;
  refreshAgain: boolean;
}

/**
 * Avatar animation relay. Presentation-only: nothing here reads or writes poker
 * or wallet state, so a fault in tracking/rendering can't affect gameplay or money.
 *
 * Multi-instance: presence lives in Postgres (realtime_presence) and frames / roster changes fan
 * out through the NOTIFY bus, so clients connected to different instances (e.g. separate Vercel
 * function instances) still see each other.
 */
@Injectable()
export class RealtimeHub implements OnModuleDestroy {
  private readonly log = new Logger("RealtimeHub");
  private readonly wss = new WebSocketServer({ noServer: true, maxPayload: 4096, perMessageDeflate: false });
  private readonly conns = new Set<Conn>();
  private readonly players = new Map<string, Conn>();
  private readonly rooms = new Map<string, RoomState>();
  private readonly heartbeat: NodeJS.Timeout;
  private readonly allowedOrigins: Set<string>;
  private readonly unsubscribe: () => void;

  constructor(
    @Inject(APP_CONFIG) config: AppConfig,
    private readonly auth: AuthService,
    private readonly pairing: PairingService,
    private readonly roomsService: RoomsService,
    private readonly db: Database,
    private readonly bus: RealtimeBus,
  ) {
    this.allowedOrigins = new Set([new URL(config.webOrigin).origin, new URL(config.publicWebUrl).origin]);
    this.wss.on("connection", (ws) => this.onConnection(ws));
    this.heartbeat = setInterval(() => this.tick(), HEARTBEAT_MS).unref();
    this.unsubscribe = this.bus.subscribe((m) => this.onBus(m));
  }

  attach(server: Server): void {
    server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      const path = (req.url ?? "").split("?")[0];
      if (path !== REALTIME_PATH) return; // let other upgrade handlers (if any) deal with it
      this.handleUpgrade(req, socket, head);
    });
  }

  /** Accept a WebSocket upgrade on {@link REALTIME_PATH} (also used by the serverless entry). */
  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    const origin = req.headers.origin;
    // Defense in depth (auth is token-based, not cookie-based). Non-browser clients send no Origin.
    if (origin && !this.allowedOrigins.has(origin)) {
      socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
      socket.destroy();
      return;
    }
    this.wss.handleUpgrade(req, socket, head, (ws) => this.wss.emit("connection", ws, req));
  }

  onModuleDestroy(): void {
    clearInterval(this.heartbeat);
    this.unsubscribe();
    for (const ws of this.wss.clients) ws.terminate();
    this.wss.close();
  }

  // ---------------------------------------------------------------------------

  private onConnection(ws: WebSocket): void {
    const conn: Conn = {
      id: randomUUID(), ws, role: "pending", sharing: true, lastInSeq: null, invalidFrames: 0,
      bucket: new TokenBucket(FRAME_BURST, FRAME_RATE), alive: true, authenticating: false,
      chain: Promise.resolve(), closed: false, dispose: [],
    };
    this.conns.add(conn);
    conn.dispose.push(this.bus.acquire());
    const authTimer = setTimeout(() => {
      if (conn.role === "pending") ws.close(CloseCode.Unauthenticated, "auth timeout");
    }, AUTH_TIMEOUT_MS);
    conn.dispose.push(() => clearTimeout(authTimer));

    ws.on("pong", () => (conn.alive = true));
    ws.on("message", (data: RawData, isBinary: boolean) => {
      const buf = toBuffer(data);
      if (isBinary) this.onFrame(conn, buf);
      else void this.onControl(conn, buf).catch((err) => this.log.error(`control error: ${(err as Error).message}`));
    });
    ws.on("close", () => this.cleanup(conn));
    ws.on("error", () => ws.terminate());
  }

  private async onControl(conn: Conn, buf: Buffer): Promise<void> {
    if (buf.byteLength > MAX_CONTROL_BYTES) return conn.ws.close(CloseCode.Policy, "control message too large");
    let msg: ClientControlMessage;
    try {
      msg = JSON.parse(buf.toString("utf8"));
    } catch {
      return this.error(conn, "bad_json", "Malformed control message");
    }
    if (typeof msg !== "object" || msg === null) return this.error(conn, "bad_message", "Malformed control message");

    switch (msg.type) {
      case "auth": {
        if (conn.role !== "pending" || conn.authenticating || typeof msg.token !== "string") {
          return this.error(conn, "bad_state", "Already authenticated");
        }
        conn.authenticating = true;
        let who;
        try {
          who = await this.auth.verify(msg.token);
        } catch {
          return conn.ws.close(CloseCode.Unauthenticated, "invalid token");
        } finally {
          conn.authenticating = false;
        }
        if (conn.ws.readyState !== WebSocket.OPEN) return;
        const previous = this.players.get(who.id);
        if (previous && previous !== conn) previous.ws.close(CloseCode.Replaced, "signed in elsewhere");
        Object.assign(conn, { role: "player", playerId: who.id, nickname: who.nickname });
        this.players.set(who.id, conn);
        this.bus.publish({ t: "x", i: this.bus.instanceId, p: who.id, c: conn.id });
        return this.send(conn, { type: "welcome", playerId: who.id, role: "player" });
      }
      case "pair": {
        if (conn.role !== "pending" || conn.authenticating) return this.error(conn, "bad_state", "Already authenticated");
        conn.authenticating = true;
        let bound;
        try {
          bound = await this.pairing.consume(msg.pairingToken);
        } finally {
          conn.authenticating = false;
        }
        if (!bound) return conn.ws.close(CloseCode.Unauthenticated, "invalid or expired pairing code");
        if (conn.ws.readyState !== WebSocket.OPEN) return;
        Object.assign(conn, { role: "device", playerId: bound.playerId, nickname: bound.nickname });
        conn.dispose.push(this.pairing.registerDevice(bound.playerId, {
          revoke: (reason) => conn.ws.close(CloseCode.Revoked, reason),
        }));
        return this.send(conn, { type: "welcome", playerId: bound.playerId, role: "capture-device" });
      }
      case "join": {
        if (conn.role !== "player") return this.error(conn, "forbidden", "Only players can join rooms");
        const def = typeof msg.roomId === "string" ? this.roomsService.get(msg.roomId) : undefined;
        if (!def) return this.error(conn, "room_not_found", "Room not found");
        return this.serial(conn, () => this.joinRoom(conn, def));
      }
      case "leave": {
        if (conn.role !== "player") return;
        return this.serial(conn, () => this.leaveRoom(conn));
      }
      case "sharing": {
        if (conn.role !== "player") return this.error(conn, "forbidden", "Only players can change sharing");
        conn.sharing = msg.enabled === true;
        return this.serial(conn, async () => {
          if (!conn.roomId) return;
          await this.db.query("UPDATE realtime_presence SET sharing = $2, seen_at = now() WHERE conn_id = $1", [conn.id, conn.sharing]);
          this.rosterChanged(conn.roomId);
        });
      }
      default:
        return this.error(conn, "unknown_type", "Unknown message type");
    }
  }

  /** Run presence mutations for one connection strictly in order. */
  private serial(conn: Conn, fn: () => Promise<void>): Promise<void> {
    const next = conn.chain.then(fn, fn);
    conn.chain = next.catch(() => undefined);
    return next;
  }

  private async joinRoom(conn: Conn, def: RoomDefinition): Promise<void> {
    if (conn.roomId) await this.leaveRoom(conn);
    if (conn.closed) return;
    const slot = await this.db.tx(async (c) => {
      await c.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`presence:${def.id}`]);
      await c.query(
        `DELETE FROM realtime_presence WHERE room_id = $1 AND seen_at < now() - make_interval(secs => $2)`,
        [def.id, PRESENCE_TTL_SEC],
      );
      const { rows } = await c.query<{ slot: number; player_id: string }>(
        "SELECT slot, player_id FROM realtime_presence WHERE room_id = $1", [def.id],
      );
      // A reconnect keeps its slot (the row is taken over by the new connection).
      let s = rows.find((r) => r.player_id === conn.playerId)?.slot;
      if (s === undefined) {
        const used = new Set(rows.map((r) => r.slot));
        for (let i = 0; i < MAX_ROOM_CONNECTIONS; i++) if (!used.has(i)) { s = i; break; }
        if (s === undefined) return null;
      }
      await c.query(
        `INSERT INTO realtime_presence (room_id, slot, player_id, nickname, sharing, conn_id)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (room_id, player_id) DO UPDATE
           SET nickname = EXCLUDED.nickname, sharing = EXCLUDED.sharing, conn_id = EXCLUDED.conn_id, seen_at = now()`,
        [def.id, s, conn.playerId, conn.nickname, conn.sharing, conn.id],
      );
      return s;
    });
    if (slot === null) return this.error(conn, "room_full", "Room is full");
    if (conn.closed) {
      await this.db.query("DELETE FROM realtime_presence WHERE conn_id = $1", [conn.id]);
      return;
    }
    const room = this.room(def);
    room.local.add(conn);
    conn.roomId = def.id;
    conn.slot = slot;
    room.outSeq.set(slot, 0);
    this.bus.publish({ t: "r", i: this.bus.instanceId, r: def.id });
    await this.refreshRoster(room);
    this.send(conn, { type: "joined", roomId: def.id, slot, facialTrackingAllowed: def.facialTrackingAllowed });
  }

  private async leaveRoom(conn: Conn): Promise<void> {
    const roomId = conn.roomId;
    if (!roomId) return;
    conn.roomId = undefined;
    conn.slot = undefined;
    const room = this.rooms.get(roomId);
    room?.local.delete(conn);
    await this.db.query("DELETE FROM realtime_presence WHERE conn_id = $1", [conn.id]).catch((err: Error) => {
      this.log.warn(`presence delete failed: ${err.message}`);
    });
    this.rosterChanged(roomId);
  }

  /** Tell every instance (including this one) that a room's presence changed. */
  private rosterChanged(roomId: string): void {
    this.bus.publish({ t: "r", i: this.bus.instanceId, r: roomId });
    const room = this.rooms.get(roomId);
    if (!room) return;
    if (room.local.size === 0) {
      this.rooms.delete(roomId);
      return;
    }
    void this.refreshRoster(room);
  }

  /** Re-read the room's presence and push the roster to local members. Coalesces concurrent calls. */
  private refreshRoster(room: RoomState): Promise<void> {
    if (room.refreshing) {
      room.refreshAgain = true;
      return room.refreshing;
    }
    room.refreshing = (async () => {
      do {
        room.refreshAgain = false;
        const { rows } = await this.db.query<{ slot: number; player_id: string; nickname: string; sharing: boolean }>(
          `SELECT slot, player_id, nickname, sharing FROM realtime_presence
            WHERE room_id = $1 AND seen_at >= now() - make_interval(secs => $2) ORDER BY slot`,
          [room.def.id, PRESENCE_TTL_SEC],
        );
        room.roster = new Map(rows.map((r) => [r.player_id, { slot: r.slot, sharing: r.sharing }]));
        const members: RosterMember[] = rows.map((r) => ({
          slot: r.slot, playerId: r.player_id, nick: r.nickname, sharing: r.sharing && room.def.facialTrackingAllowed,
        }));
        const msg: ServerControlMessage = { type: "roster", roomId: room.def.id, members };
        for (const c of room.local) this.send(c, msg);
      } while (room.refreshAgain);
    })()
      .catch((err: Error) => this.log.warn(`roster refresh failed: ${err.message}`))
      .finally(() => (room.refreshing = null));
    return room.refreshing;
  }

  // ---------------------------------------------------------------------------

  private onFrame(source: Conn, buf: Buffer): void {
    if (source.role === "pending") return source.ws.close(CloseCode.Unauthenticated, "not authenticated");
    if (!source.bucket.take()) return; // over rate: drop silently (latest-state stream)
    if (buf.byteLength !== ANIMATION_FRAME_BYTES) return this.invalidFrame(source);
    let seq: number;
    try {
      seq = decodeAnimationFrame(buf).seq; // full structural validation
    } catch {
      return this.invalidFrame(source);
    }
    if (source.lastInSeq !== null && !isSeqNewer(seq, source.lastInSeq)) return; // stale / duplicate
    source.lastInSeq = seq;

    // The identity on the frame always comes from the authenticated connection.
    const playerId = source.playerId!;
    const kind = source.role === "device" ? "d" : "p";
    if (kind === "p" && !source.roomId) return; // a desktop that isn't in a room has no audience
    this.deliverFrame(playerId, kind, buf);
    if (this.bus.listening) this.bus.publish({ t: "f", i: this.bus.instanceId, p: playerId, s: kind, b: buf.toString("base64") });
  }

  /**
   * Deliver one player's frame to the local connections that should see it: everyone in a room
   * with them (if they share), and — for paired-phone frames — the owner's own desktop.
   */
  private deliverFrame(playerId: string, kind: "p" | "d", buf: Buffer): void {
    const owner = this.players.get(playerId);
    let ownerServed = false;
    for (const room of this.rooms.values()) {
      const entry = room.roster.get(playerId);
      if (!entry) continue;
      // The local owner's connection has the freshest sharing flag; the roster covers remote owners.
      const sharing = owner && owner.roomId === room.def.id ? owner.sharing : entry.sharing;
      const share = room.def.facialTrackingAllowed && sharing;
      const targets: Conn[] = [];
      for (const c of room.local) {
        if (c.playerId === playerId) {
          if (kind === "d") { targets.push(c); ownerServed = true; }
        } else if (share) targets.push(c);
      }
      if (targets.length === 0) continue;
      const out = Buffer.from(buf);
      const outSeq = ((room.outSeq.get(entry.slot) ?? 0) + 1) >>> 0;
      room.outSeq.set(entry.slot, outSeq);
      stampPlayerSlot(out, entry.slot);
      // Re-sequence per slot so receivers see one monotonic stream even if the
      // owner switches between desktop webcam and paired phone.
      out.writeUInt32LE(outSeq, 4);
      for (const c of targets) this.sendBinary(c, out);
    }
    if (kind === "d" && owner && !ownerServed) {
      // Owner not in a room (yet): the paired phone still drives the owner's own preview avatar.
      const out = Buffer.from(buf);
      stampPlayerSlot(out, SELF_SLOT);
      this.sendBinary(owner, out);
    }
  }

  private onBus(m: BusMessage): void {
    switch (m.t) {
      case "f":
        if (m.i !== this.bus.instanceId) this.deliverFrame(m.p, m.s, Buffer.from(m.b, "base64"));
        return;
      case "r": {
        const room = m.i !== this.bus.instanceId ? this.rooms.get(m.r) : undefined;
        if (room) void this.refreshRoster(room);
        return;
      }
      case "tb": {
        const room = this.rooms.get(m.r);
        if (!room) return;
        const msg: ServerControlMessage = { type: "table", roomId: m.r, version: m.v };
        for (const c of room.local) this.send(c, msg);
        return;
      }
      case "x": {
        if (m.i === this.bus.instanceId) return;
        const previous = this.players.get(m.p);
        if (previous && previous.id !== m.c) previous.ws.close(CloseCode.Replaced, "signed in elsewhere");
        return;
      }
      default:
        return;
    }
  }

  private invalidFrame(conn: Conn): void {
    if (++conn.invalidFrames > MAX_INVALID_FRAMES) conn.ws.close(CloseCode.Policy, "too many invalid frames");
  }

  private room(def: RoomDefinition): RoomState {
    let r = this.rooms.get(def.id);
    if (!r) {
      r = { def, local: new Set(), roster: new Map(), outSeq: new Map(), refreshing: null, refreshAgain: false };
      this.rooms.set(def.id, r);
    }
    return r;
  }

  private cleanup(conn: Conn): void {
    conn.closed = true;
    this.conns.delete(conn);
    for (const d of conn.dispose) d();
    conn.dispose = [];
    if (conn.role === "player") {
      void this.serial(conn, () => this.leaveRoom(conn));
      if (this.players.get(conn.playerId!) === conn) this.players.delete(conn.playerId!);
    }
  }

  private tick(): void {
    const inRooms: string[] = [];
    for (const conn of this.conns) {
      if (!conn.alive) {
        conn.ws.terminate(); // missed a heartbeat → dead peer; 'close' runs cleanup
        continue;
      }
      conn.alive = false;
      conn.ws.ping();
      if (conn.roomId) inRooms.push(conn.id);
    }
    if (inRooms.length === 0) return;
    void this.db
      .query("UPDATE realtime_presence SET seen_at = now() WHERE conn_id = ANY($1)", [inRooms])
      .then(() => { for (const room of this.rooms.values()) void this.refreshRoster(room); })
      .catch((err: Error) => this.log.warn(`presence heartbeat failed: ${err.message}`));
  }

  private send(conn: Conn, msg: ServerControlMessage): void {
    if (conn.ws.readyState === WebSocket.OPEN) conn.ws.send(JSON.stringify(msg));
  }

  private sendBinary(conn: Conn, buf: Buffer): void {
    // Latest-state semantics: if a receiver is backed up, drop instead of queueing stale frames.
    if (conn.ws.readyState === WebSocket.OPEN && conn.ws.bufferedAmount < BACKPRESSURE_BYTES) {
      conn.ws.send(buf, { binary: true });
    }
  }

  private error(conn: Conn, code: string, message: string): void {
    this.send(conn, { type: "error", code, message });
  }
}

function toBuffer(data: RawData): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.from(data);
}
