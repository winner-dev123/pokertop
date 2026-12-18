import {
  ANIMATION_FRAME_BYTES, type AnimationFrame, AnimationState, AnimationDecodeError, type ClientControlMessage,
  type ServerControlMessage, TrackingStatus, decodeAnimationFrame, encodeAnimationFrame,
} from "@pokertop/shared";
import type { Quat } from "../math/quat";
import { FrameSendPolicy, backoffDelay } from "./frameSender";

export type ConnectionState = "idle" | "connecting" | "authenticating" | "ready" | "reconnecting" | "closed" | "failed";

export type RealtimeCredentials = { type: "auth"; token: string } | { type: "pair"; pairingToken: string };

export interface RealtimeHandlers {
  onState?: (state: ConnectionState, detail?: string) => void;
  onControl?: (msg: ServerControlMessage) => void;
  onFrame?: (frame: AnimationFrame, receivedAt: number) => void;
}

/** Server error codes after which retrying with the same credentials is pointless. */
const FATAL_CODES = new Set([
  "unauthorized", "invalid_token", "auth_failed", "forbidden",
  "pairing_invalid", "pairing_expired", "pairing_revoked", "invalid_pairing_token",
]);
/** Application close codes 4000–4099 are treated as "do not reconnect". */
const isFatalClose = (code: number) => code >= 4000 && code < 4100;

/** Drop outgoing animation frames when this much data is still queued in the socket. */
const MAX_BUFFERED_BYTES = ANIMATION_FRAME_BYTES * 8;

/**
 * Framework-free WebSocket client for presence + avatar animation.
 * - JSON text frames for control, 81-byte binary frames for animation.
 * - Exponential-backoff reconnect that re-authenticates and re-joins.
 * - Animation sends are rate-limited, change-gated, and dropped (never queued) under backpressure.
 */
export class RealtimeClient {
  private ws: WebSocket | null = null;
  private attempt = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private desiredRoom: string | null = null;
  private desiredSharing: boolean | null = null;
  private seq = 0;
  private readonly sendBuf = new Uint8Array(ANIMATION_FRAME_BYTES);
  private readonly policy = new FrameSendPolicy();
  private state: ConnectionState = "idle";
  private disposed = false;
  role: "player" | "capture-device" | null = null;
  playerId: string | null = null;
  framesSent = 0;
  framesDropped = 0;

  constructor(private readonly url: string, private readonly credentials: RealtimeCredentials, private readonly handlers: RealtimeHandlers = {}) {}

  get connectionState(): ConnectionState {
    return this.state;
  }

  connect(): void {
    if (this.disposed) return;
    this.clearRetry();
    this.setState(this.attempt === 0 ? "connecting" : "reconnecting");
    let ws: WebSocket;
    try {
      ws = new WebSocket(this.url);
    } catch (err) {
      this.scheduleReconnect(String(err));
      return;
    }
    ws.binaryType = "arraybuffer";
    this.ws = ws;
    ws.onopen = () => {
      this.setState("authenticating");
      this.sendControl(this.credentials);
    };
    ws.onmessage = (ev) => this.onMessage(ev);
    ws.onclose = (ev) => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.role = null;
      if (this.disposed) return;
      if (isFatalClose(ev.code)) { this.setState("failed", ev.reason || `closed (${ev.code})`); return; }
      this.scheduleReconnect(ev.reason);
    };
    ws.onerror = () => {
      // onclose follows; nothing else to do here.
    };
  }

  /** Join (or re-join after reconnect) a room. */
  join(roomId: string): void {
    this.desiredRoom = roomId;
    if (this.state === "ready") this.sendControl({ type: "join", roomId });
  }

  leave(): void {
    this.desiredRoom = null;
    if (this.state === "ready") this.sendControl({ type: "leave" });
  }

  setSharing(enabled: boolean): void {
    this.desiredSharing = enabled;
    if (this.state === "ready") this.sendControl({ type: "sharing", enabled });
  }

  /**
   * Offer an animation frame. Returns true if it was actually sent.
   * The playerSlot we write is ignored — the server stamps the authenticated slot.
   */
  offerFrame(now: number, bs: Float32Array, head: Readonly<Quat>, status: TrackingStatus, eye: [number, number] | null = null): boolean {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN || this.state !== "ready") return false;
    if (!this.policy.shouldSend(now, bs, head, status)) return false;
    if (ws.bufferedAmount > MAX_BUFFERED_BYTES) {
      this.framesDropped++;
      return false;
    }
    this.seq = (this.seq + 1) >>> 0;
    encodeAnimationFrame(
      {
        version: 1, playerSlot: 0, seq: this.seq, timestamp: performance.timeOrigin + now,
        tracking: status, state: AnimationState.Idle, headRotation: [head[0], head[1], head[2], head[3]], eye, blendshapes: bs,
      },
      this.sendBuf,
    );
    ws.send(this.sendBuf);
    this.policy.markSent(now, bs, head, status);
    this.framesSent++;
    return true;
  }

  close(): void {
    this.disposed = true;
    this.clearRetry();
    const ws = this.ws;
    this.ws = null;
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) ws.close(1000, "client closing");
    this.setState("closed");
  }

  private onMessage(ev: MessageEvent): void {
    if (typeof ev.data !== "string") {
      try {
        const frame = decodeAnimationFrame(ev.data as ArrayBuffer);
        this.handlers.onFrame?.(frame, performance.now());
      } catch (err) {
        if (!(err instanceof AnimationDecodeError)) throw err;
      }
      return;
    }
    let msg: ServerControlMessage;
    try {
      msg = JSON.parse(ev.data) as ServerControlMessage;
    } catch {
      return;
    }
    if (!msg || typeof msg !== "object" || typeof (msg as { type?: unknown }).type !== "string") return;
    switch (msg.type) {
      case "welcome":
        this.attempt = 0;
        this.role = msg.role;
        this.playerId = msg.playerId;
        this.policy.reset();
        this.setState("ready");
        if (this.desiredRoom && msg.role === "player") this.sendControl({ type: "join", roomId: this.desiredRoom });
        if (this.desiredSharing !== null && msg.role === "player") this.sendControl({ type: "sharing", enabled: this.desiredSharing });
        break;
      case "error":
        if (FATAL_CODES.has(msg.code)) {
          this.disposed = true;
          this.setState("failed", msg.message);
          this.ws?.close(1000);
        }
        break;
      default:
        break;
    }
    this.handlers.onControl?.(msg);
  }

  private sendControl(msg: ClientControlMessage): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  private scheduleReconnect(detail?: string): void {
    if (this.disposed) return;
    const delay = backoffDelay(this.attempt++);
    this.setState("reconnecting", detail);
    this.retryTimer = setTimeout(() => this.connect(), delay);
  }

  private clearRetry(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
  }

  private setState(s: ConnectionState, detail?: string): void {
    this.state = s;
    this.handlers.onState?.(s, detail);
  }
}

