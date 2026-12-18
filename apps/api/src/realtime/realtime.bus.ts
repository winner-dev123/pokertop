import { randomUUID } from "node:crypto";
import { Inject, Injectable, Logger, type OnModuleDestroy } from "@nestjs/common";
import pg from "pg";
import { APP_CONFIG, type AppConfig } from "../config/config.js";
import { Database } from "../db/database.js";

export const BUS_CHANNEL = "pokertop_rt";

/**
 * Messages fanned out between API instances. On Vercel every WebSocket is pinned to one function
 * instance and instances share no memory, so anything another instance's clients must see goes
 * through Postgres NOTIFY. `i` is the sender's instance id (receivers skip their own echoes).
 */
export type BusMessage =
  /** Animation frame of player `p` (base64), from their desktop (`s: "p"`) or paired phone (`s: "d"`). */
  | { t: "f"; i: string; p: string; s: "p" | "d"; b: string }
  /** Presence in room `r` changed: re-read the roster. */
  | { t: "r"; i: string; r: string }
  /** Play table in room `r` changed to version `v` (sent by the poker service inside its transaction). */
  | { t: "tb"; r: string; v: number }
  /** Player `p` revoked their paired devices. */
  | { t: "rv"; i: string; p: string }
  /** Player `p` signed in on connection `c`: other connections of `p` must close. */
  | { t: "x"; i: string; p: string; c: string };

const IDLE_CLOSE_MS = 60_000;
const RETRY_MS = 1_000;
const MAX_QUEUE = 2_000;

/**
 * Postgres LISTEN/NOTIFY bus. LISTEN needs a session-level connection, so it uses the direct
 * (unpooled) URL; the connection opens while there are local WebSocket clients and closes when idle.
 */
@Injectable()
export class RealtimeBus implements OnModuleDestroy {
  readonly instanceId = randomUUID();
  private readonly log = new Logger("RealtimeBus");
  private readonly handlers = new Set<(m: BusMessage) => void>();
  private client: pg.Client | null = null;
  private connecting: Promise<void> | null = null;
  private users = 0;
  private idleTimer: NodeJS.Timeout | null = null;
  private retryTimer: NodeJS.Timeout | null = null;
  private destroyed = false;
  private queue: string[] = [];
  private flushing = false;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly db: Database,
  ) {}

  subscribe(fn: (m: BusMessage) => void): () => void {
    this.handlers.add(fn);
    return () => this.handlers.delete(fn);
  }

  /** Declare interest in receiving messages (one per local connection). Returns the release function. */
  acquire(): () => void {
    this.users++;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    void this.ensureListening();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (--this.users === 0 && !this.destroyed) {
        this.idleTimer = setTimeout(() => this.stopListening(), IDLE_CLOSE_MS);
        this.idleTimer.unref();
      }
    };
  }

  /**
   * Fire-and-forget publish, in order. Messages queued while a send is in flight go out together in
   * one statement (one query at a time on the connection; batching keeps up with frame rates).
   */
  publish(m: BusMessage): void {
    if (this.queue.length >= MAX_QUEUE) this.queue.shift(); // latest-state stream: drop the oldest
    this.queue.push(JSON.stringify(m));
    if (!this.flushing) void this.flush();
  }

  private async flush(): Promise<void> {
    this.flushing = true;
    try {
      while (this.queue.length > 0) {
        const batch = this.queue.splice(0, 256);
        const q = this.client ?? this.db.pool;
        await q
          .query("SELECT pg_notify($1, x) FROM unnest($2::text[]) WITH ORDINALITY AS t(x, n) ORDER BY n", [BUS_CHANNEL, batch])
          .catch((err: Error) => this.log.warn(`publish failed: ${err.message}`));
      }
    } finally {
      this.flushing = false;
    }
  }

  get listening(): boolean {
    return this.client !== null;
  }

  /** Resolves once LISTEN is active (or failed). Exposed for tests and the hub's first join. */
  ensureListening(): Promise<void> {
    if (this.client || this.destroyed) return Promise.resolve();
    this.connecting ??= this.connect().finally(() => (this.connecting = null));
    return this.connecting;
  }

  private async connect(): Promise<void> {
    const client = new pg.Client({ connectionString: this.config.databaseUrlUnpooled });
    client.on("notification", (n) => {
      if (n.channel !== BUS_CHANNEL || !n.payload) return;
      let m: BusMessage;
      try {
        m = JSON.parse(n.payload) as BusMessage;
      } catch {
        return;
      }
      for (const h of this.handlers) {
        try {
          h(m);
        } catch (err) {
          this.log.error(`handler error: ${(err as Error).message}`);
        }
      }
    });
    const lost = (why: string) => {
      if (this.client !== client) return;
      this.client = null;
      this.log.warn(`listener lost (${why})`);
      if (this.users > 0) this.scheduleRetry();
    };
    client.on("error", (err) => lost(err.message));
    client.on("end", () => lost("ended"));
    try {
      await client.connect();
      await client.query(`LISTEN ${BUS_CHANNEL}`);
      if (this.destroyed || this.users === 0) {
        await client.end().catch(() => undefined);
        return;
      }
      this.client = client;
    } catch (err) {
      this.log.warn(`listen failed: ${(err as Error).message}`);
      await client.end().catch(() => undefined);
      this.scheduleRetry();
    }
  }

  private scheduleRetry(): void {
    if (this.retryTimer || this.destroyed) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (this.users > 0) void this.ensureListening();
    }, RETRY_MS);
    this.retryTimer.unref();
  }

  private stopListening(): void {
    this.idleTimer = null;
    const c = this.client;
    this.client = null;
    if (c) void c.end().catch(() => undefined);
  }

  async onModuleDestroy(): Promise<void> {
    this.destroyed = true;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    await this.connecting?.catch(() => undefined);
    const c = this.client;
    this.client = null;
    if (c) await c.end().catch(() => undefined);
  }
}
