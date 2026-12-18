import { isKnownCurrency } from "@pokertop/shared";
import { z } from "zod";

const bool = z
  .enum(["true", "false", "1", "0", ""])
  .optional()
  .transform((v) => v === "true" || v === "1");
const csv = z
  .string()
  .optional()
  .transform((v) => (v ?? "").split(",").map((s) => s.trim()).filter(Boolean));

const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  DATABASE_URL: z.string().min(1),
  /** Direct (non-pooled) connection for LISTEN/NOTIFY; transaction-mode poolers drop LISTEN. Defaults to DATABASE_URL. */
  DATABASE_URL_UNPOOLED: z.string().optional().default(""),
  WEB_ORIGIN: z.string().url().default("http://localhost:3000"),
  PUBLIC_WEB_URL: z.string().url().default("http://localhost:3000"),
  TRUST_PROXY: bool,
  AUTH_JWT_SECRET: z.string().min(32, "AUTH_JWT_SECRET must be at least 32 characters"),
  AUTH_DEV_GUEST: bool,
  DEV_GUEST_STARTING_BALANCE: z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER).default(0),
  DEFAULT_CURRENCY: z.string().default("USD"),
  ENABLED_CURRENCIES: csv,
  SMTP_URL: z.string().optional().default(''),
  MAIL_FROM: z.string().optional().default('PokerTop <no-reply@localhost>'),
  AUTH_IP_LIMIT_PER_15MIN: z.coerce.number().int().min(1).default(10),
  /** Per-adjustment cap for staff balance changes, in minor units (default 10,000.00). */
  ADMIN_MAX_ADJUSTMENT_MINOR: z.coerce.number().int().min(1).max(Number.MAX_SAFE_INTEGER).default(1_000_000),
  EVENBETER_BASE_URL: z.string().optional().default(""),
  EVENBETER_CLIENT_ID: z.string().optional().default(""),
  EVENBETER_SECRET_KEY: z.string().optional().default(""),
  EVENBETER_SEAMLESS_KEY: z.string().optional().default(""),
  EVENBETER_AUTH_TYPE: z.string().optional().default(""),
  EVENBETER_LANG: z.string().optional().default("en"),
  EVENBETER_ALLOWED_IPS: csv,
  EVENBETER_ALLOWED_REDIRECT_HOSTS: csv,
});

export interface AppConfig {
  env: "development" | "test" | "production";
  port: number;
  databaseUrl: string;
  databaseUrlUnpooled: string;
  webOrigin: string;
  publicWebUrl: string;
  trustProxy: boolean;
  auth: { jwtSecret: Uint8Array; devGuest: boolean; devGuestStartingBalance: number };
  currencies: { default: string; enabled: readonly string[] };
  mail: { smtpUrl: string; from: string };
  accounts: { ipLimitPer15Min: number };
  admin: { maxAdjustmentMinor: number };
  evenbeter: {
    baseUrl: string;
    clientId: string;
    secretKey: string;
    seamlessKey: string;
    authType: string;
    lang: string;
    allowedIps: readonly string[];
    allowedRedirectHosts: readonly string[];
    /** Session launch is possible only when every credential is present. */
    sessionConfigured: boolean;
    /** Callbacks can be verified only when the seamless key is present. */
    walletConfigured: boolean;
  };
}

export const APP_CONFIG = Symbol("APP_CONFIG");

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  - ${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`Invalid configuration:\n${issues}`);
  }
  const e = parsed.data;
  const enabled = e.ENABLED_CURRENCIES.length ? e.ENABLED_CURRENCIES : [e.DEFAULT_CURRENCY];
  for (const c of enabled) if (!isKnownCurrency(c)) throw new Error(`Invalid configuration: unknown currency ${c}`);
  if (!enabled.includes(e.DEFAULT_CURRENCY)) throw new Error("Invalid configuration: DEFAULT_CURRENCY must be enabled");

  if (e.NODE_ENV === "production") {
    if (e.AUTH_DEV_GUEST) throw new Error("Invalid configuration: AUTH_DEV_GUEST must be disabled in production");
    if (e.EVENBETER_SEAMLESS_KEY && e.EVENBETER_ALLOWED_IPS.length === 0) {
      throw new Error("Invalid configuration: EVENBETER_ALLOWED_IPS is required in production");
    }
  }

  const sessionConfigured = Boolean(
    e.EVENBETER_BASE_URL && e.EVENBETER_CLIENT_ID && e.EVENBETER_SECRET_KEY && e.EVENBETER_AUTH_TYPE,
  );
  return {
    env: e.NODE_ENV,
    port: e.PORT,
    databaseUrl: e.DATABASE_URL,
    databaseUrlUnpooled: e.DATABASE_URL_UNPOOLED || directDatabaseUrl(e.DATABASE_URL),
    webOrigin: e.WEB_ORIGIN.replace(/\/$/, ""),
    publicWebUrl: e.PUBLIC_WEB_URL.replace(/\/$/, ""),
    trustProxy: e.TRUST_PROXY,
    auth: {
      jwtSecret: new TextEncoder().encode(e.AUTH_JWT_SECRET),
      devGuest: e.AUTH_DEV_GUEST,
      devGuestStartingBalance: e.DEV_GUEST_STARTING_BALANCE,
    },
    currencies: { default: e.DEFAULT_CURRENCY, enabled },
    mail: { smtpUrl: e.SMTP_URL, from: e.MAIL_FROM },
    accounts: {
      ipLimitPer15Min: e.AUTH_IP_LIMIT_PER_15MIN,
    },
    admin: { maxAdjustmentMinor: e.ADMIN_MAX_ADJUSTMENT_MINOR },
    evenbeter: {
      baseUrl: e.EVENBETER_BASE_URL.replace(/\/$/, ""),
      clientId: e.EVENBETER_CLIENT_ID,
      secretKey: e.EVENBETER_SECRET_KEY,
      seamlessKey: e.EVENBETER_SEAMLESS_KEY,
      authType: e.EVENBETER_AUTH_TYPE,
      lang: e.EVENBETER_LANG,
      allowedIps: e.EVENBETER_ALLOWED_IPS,
      allowedRedirectHosts: e.EVENBETER_ALLOWED_REDIRECT_HOSTS,
      sessionConfigured,
      walletConfigured: Boolean(e.EVENBETER_SEAMLESS_KEY),
    },
  };
}

/**
 * LISTEN/NOTIFY needs a session connection, which transaction-mode poolers don't provide. Neon
 * names its pooled endpoint "<endpoint>-pooler.<region>…"; the direct endpoint is the same host
 * without "-pooler". Other URLs are returned unchanged.
 */
export function directDatabaseUrl(url: string): string {
  try {
    const u = new URL(url);
    if (!u.hostname.endsWith(".neon.tech") || !u.hostname.includes("-pooler.")) return url;
    u.hostname = u.hostname.replace("-pooler.", ".");
    return u.toString();
  } catch {
    return url;
  }
}
