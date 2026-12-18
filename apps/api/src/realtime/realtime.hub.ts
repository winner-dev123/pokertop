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
import { PairingService } from "../pairing/pairing.service.js";
import { type RoomDefinition, RoomsService } from "../rooms/rooms.service.js";
import { TokenBucket } from "./token-bucket.js";

export const REALTIME_PATH = "/realtime";
/** Slot value stamped on frames delivered to their owner while not seated in a room. */
export const SELF_SLOT = 0xffff;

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
  dispose: (() => void)[];
}

interface RoomState {
  def: RoomDefinition;
  members: Map<number, Conn>;
  outSeq: Map<number, number>;
}

/**
 * Avatar animation relay. Presentation-only: nothing here reads or writes poker
 * or wallet state, so a fault in tracking/rendering can't affect gameplay or money.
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

  constructor(
    @Inject(APP_CONFIG) config: AppConfig,
    private readonly auth: AuthService,
    private readonly pairing: PairingService,
    private readonly roomsService: RoomsService,
  ) {
    this.allowedOrigins = new Set([new URL(config.webOrigin).origin, new URL(config.publicWebUrl).origin]);
    this.wss.on("connection", (ws) => this.onConnection(ws));
    this.heartbeat = setInterval(() => this.ping(), HEARTBEAT_MS).unref();
  }

  attach(server: Server): void {
    server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      const path = (req.url ?? "").split("?")[0];
      if (path !== REALTIME_PATH) return; // let other upgrade handlers (if any) deal with it
      const origin = req.headers.origin;
      // Defense in depth (auth is token-based, not cookie-based). Non-browser clients send no Origin.
      if (origin && !this.allowedOrigins.has(origin)) {
        socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
        socket.destroy();
        return;
      }
      this.wss.handleUpgrade(req, socket, head, (ws) => this.wss.emit("connection", ws, req));
    });
  }

  onModuleDestroy(): void {
    clearInterval(this.heartbeat);
    for (const ws of this.wss.clients) ws.terminate();
    this.wss.close();
  }

  // ---------------------------------------------------------------------------

  private onConnection(ws: WebSocket): void {
    const conn: Conn = {
      ws, role: "pending", sharing: true, lastInSeq: null, invalidFrames: 0,
      bucket: new TokenBucket(FRAME_BURST, FRAME_RATE), alive: true, authenticating: false, dispose: [],
    };
    this.conns.add(conn);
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
        return this.send(conn, { type: "welcome", playerId: who.id, role: "player" });
      }
      case "pair": {
        if (conn.role !== "pending" || conn.authenticating) return this.error(conn, "bad_state", "Already authenticated");
        const bound = this.pairing.consume(msg.pairingToken);
        if (!bound) return conn.ws.close(CloseCode.Unauthenticated, "invalid or expired pairing code");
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
        this.leaveRoom(conn);
        const room = this.room(def);
        let slot = -1;
        for (let i = 0; i < def.maxSeats; i++) if (!room.members.has(i)) { slot = i; break; }
        if (slot < 0) return this.error(conn, "room_full", "Room is full");
        room.members.set(slot, conn);
        room.outSeq.set(slot, 0);
        conn.roomId = def.id;
        conn.slot = slot;
        this.roomsService.setOccupancy(def.id, room.members.size);
        this.send(conn, { type: "joined", roomId: def.id, slot, facialTrackingAllowed: def.facialTrackingAllowed });
        return this.broadcastRoster(room);
      }
      case "leave": {
        if (conn.role !== "player") return;
        return this.leaveRoom(conn);
      }
      case "sharing": {
        if (conn.role !== "player") return this.error(conn, "forbidden", "Only players can change sharing");
        conn.sharing = msg.enabled === true;
        const room = conn.roomId ? this.rooms.get(conn.roomId) : undefined;
        if (room) this.broadcastRoster(room);
        return;
      }
      default:
        return this.error(conn, "unknown_type", "Unknown message type");
    }
  }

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
    const owner = source.role === "device" ? this.players.get(source.playerId!) : source;
    const room = owner?.roomId ? this.rooms.get(owner.roomId) : undefined;

    if (!owner || !room || owner.slot === undefined) {
      // Owner not seated: a paired phone still drives the owner's own preview avatar.
      if (source.role === "device" && owner) {
        stampPlayerSlot(buf, SELF_SLOT);
        this.sendBinary(owner, buf);
      }
      return;
    }

    const slot = owner.slot;
    const outSeq = ((room.outSeq.get(slot) ?? 0) + 1) >>> 0;
    room.outSeq.set(slot, outSeq);
    stampPlayerSlot(buf, slot);
    // Re-sequence per slot so receivers see one monotonic stream even if the
    // owner switches between desktop webcam and paired phone.
    buf.writeUInt32LE(outSeq, 4);

    const shareWithRoom = room.def.facialTrackingAllowed && owner.sharing;
    if (source.role === "device") this.sendBinary(owner, buf);
    if (!shareWithRoom) return;
    for (const member of room.members.values()) {
      if (member !== owner) this.sendBinary(member, buf);
    }
  }

  private invalidFrame(conn: Conn): void {
    if (++conn.invalidFrames > MAX_INVALID_FRAMES) conn.ws.close(CloseCode.Policy, "too many invalid frames");
  }

  private room(def: RoomDefinition): RoomState {
    let r = this.rooms.get(def.id);
    if (!r) this.rooms.set(def.id, (r = { def, members: new Map(), outSeq: new Map() }));
    return r;
  }

  private leaveRoom(conn: Conn): void {
    if (!conn.roomId || conn.slot === undefined) return;
    const room = this.rooms.get(conn.roomId);
    conn.roomId = undefined;
    const slot = conn.slot;
    conn.slot = undefined;
    if (!room || room.members.get(slot) !== conn) return;
    room.members.delete(slot);
    room.outSeq.delete(slot);
    this.roomsService.setOccupancy(room.def.id, room.members.size);
    if (room.members.size === 0) this.rooms.delete(room.def.id);
    else this.broadcastRoster(room);
  }

  private broadcastRoster(room: RoomState): void {
    const members: RosterMember[] = [...room.members.entries()].map(([slot, c]) => ({
      slot, playerId: c.playerId!, nick: c.nickname!, sharing: c.sharing && room.def.facialTrackingAllowed,
    }));
    const msg: ServerControlMessage = { type: "roster", roomId: room.def.id, members };
    for (const c of room.members.values()) this.send(c, msg);
  }

  private cleanup(conn: Conn): void {
    this.conns.delete(conn);
    for (const d of conn.dispose) d();
    conn.dispose = [];
    if (conn.role === "player") {
      this.leaveRoom(conn);
      if (this.players.get(conn.playerId!) === conn) this.players.delete(conn.playerId!);
    }
  }

  private ping(): void {
    for (const conn of this.conns) {
      if (!conn.alive) {
        conn.ws.terminate(); // missed a heartbeat → dead peer; 'close' runs cleanup
        continue;
      }
      conn.alive = false;
      conn.ws.ping();
    }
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
