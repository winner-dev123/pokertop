import { readdir, readFile } from "node:fs/promises";
import { Inject, Injectable, Logger, type OnModuleDestroy } from "@nestjs/common";
import pg from "pg";
import { APP_CONFIG, type AppConfig } from "../config/config.js";

// BIGINT (OID 20) arrives as a string. Parse to number but refuse anything that
// would lose precision — a silently-rounded balance is worse than a crash.
pg.types.setTypeParser(20, (v: string) => {
  const n = Number(v);
  if (!Number.isSafeInteger(n)) throw new RangeError(`BIGINT out of safe range: ${v}`);
  return n;
});

export type Queryable = Pick<pg.PoolClient, "query">;

export class SerializationRetryExceeded extends Error {}

@Injectable()
export class Database implements OnModuleDestroy {
  private readonly log = new Logger(Database.name);
  readonly pool: pg.Pool;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.pool = new pg.Pool({ connectionString: config.databaseUrl, max: 20 });
    this.pool.on("error", (err) => this.log.error(`idle client error: ${err.message}`));
  }

  query<R extends pg.QueryResultRow = any>(text: string, params?: unknown[]): Promise<pg.QueryResult<R>> {
    return this.pool.query<R>(text, params as any[]);
  }

  /**
   * Run `fn` inside a READ COMMITTED transaction. Callers take explicit row locks
   * (SELECT … FOR UPDATE) for anything that must serialize.
   */
  async tx<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const result = await fn(client);
      await client.query("COMMIT");
      return result;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}

export function isUniqueViolation(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: string }).code === "23505";
}

const MIGRATIONS_DIR = new URL("../../migrations/", import.meta.url);

/** Apply pending SQL migrations in filename order, each in its own transaction. */
export async function migrate(pool: pg.Pool, log: (m: string) => void = () => undefined): Promise<string[]> {
  await pool.query(
    "CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())",
  );
  const files = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith(".sql")).sort();
  const applied = new Set(
    (await pool.query<{ name: string }>("SELECT name FROM schema_migrations")).rows.map((r) => r.name),
  );
  const ran: string[] = [];
  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = await readFile(new URL(file, MIGRATIONS_DIR), "utf8");
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      // Serialize concurrent migrators (e.g. several instances booting at once).
      await client.query("SELECT pg_advisory_xact_lock(727274)");
      const again = await client.query("SELECT 1 FROM schema_migrations WHERE name = $1", [file]);
      if (again.rowCount === 0) {
        await client.query(sql);
        await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [file]);
        ran.push(file);
        log(`applied migration ${file}`);
      }
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }
  return ran;
}
