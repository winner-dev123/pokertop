import { createHash } from "node:crypto";
import type { AddressInfo } from "node:net";
import type { INestApplication } from "@nestjs/common";
import pg from "pg";
import { createApp } from "../src/app.factory.js";
import { type AppConfig, loadConfig } from "../src/config/config.js";

export const TEST_DB = process.env.TEST_DATABASE_URL;
export const SEAMLESS_KEY = "test-seamless-key-0123456789";

export function testConfig(overrides: Record<string, string> = {}): AppConfig {
  return loadConfig({
    NODE_ENV: "test",
    DATABASE_URL: TEST_DB ?? "postgres://unused",
    AUTH_JWT_SECRET: "x".repeat(48),
    AUTH_DEV_GUEST: "true",
    DEV_GUEST_STARTING_BALANCE: "10000",
    DEFAULT_CURRENCY: "USD",
    ENABLED_CURRENCIES: "USD,EUR",
    EVENBETER_SEAMLESS_KEY: SEAMLESS_KEY,
    AUTH_IP_LIMIT_PER_15MIN: "1000",
    ...overrides,
  });
}

/** Drop and recreate the public schema so every test file starts clean. */
export async function resetDatabase(): Promise<void> {
  const pool = new pg.Pool({ connectionString: TEST_DB });
  try {
    await pool.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  } finally {
    await pool.end();
  }
}

export async function startApp(config = testConfig()): Promise<{ app: INestApplication; base: string; ws: string }> {
  const app = await createApp(config, { logger: false });
  await app.listen(0, "127.0.0.1");
  const { port } = app.getHttpServer().address() as AddressInfo;
  return { app, base: `http://127.0.0.1:${port}/api`, ws: `ws://127.0.0.1:${port}/realtime` };
}

export function sign(raw: string, key = SEAMLESS_KEY): string {
  return createHash("sha256").update(raw + key).digest("hex");
}

export async function guest(base: string, nickname = `p${Math.random().toString(36).slice(2, 9)}`) {
  const r = await fetch(`${base}/auth/guest`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ nickname }),
  });
  if (r.status !== 201) throw new Error(`guest login failed: ${r.status} ${await r.text()}`);
  return (await r.json()) as { token: string; player: { id: string; nickname: string; currency: string } };
}
