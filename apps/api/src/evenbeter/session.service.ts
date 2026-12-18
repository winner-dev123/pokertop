import { Inject, Injectable, Logger, ServiceUnavailableException, BadGatewayException } from "@nestjs/common";
import { APP_CONFIG, type AppConfig } from "../config/config.js";
import { sha256Hex } from "../common/crypto.js";
import { sessionSignaturePayload } from "./evenbeter.contract.js";

export interface SessionParams {
  userId: string;
  nick: string;
  lang: string;
  currency: string;
  authType: string;
}

export interface SignedSessionRequest {
  url: string;
  params: SessionParams;
  sign: string;
}

/** Pure: builds the signed request (unit-tested; no I/O). */
export function buildSessionRequest(
  cfg: AppConfig["evenbeter"],
  player: { id: string; nickname: string; currency: string },
): SignedSessionRequest {
  const params: SessionParams = {
    userId: player.id,
    nick: player.nickname,
    lang: cfg.lang,
    currency: player.currency,
    authType: cfg.authType,
  };
  const sign = sha256Hex(sessionSignaturePayload({ ...params }, cfg.secretKey));
  const url = `${cfg.baseUrl}/api/web/v2/app/users/${encodeURIComponent(player.id)}/session?clientId=${encodeURIComponent(cfg.clientId)}`;
  return { url, params, sign };
}

/**
 * Validate the provider's redirect URL before handing it to the browser:
 * https only, and the host must be explicitly allowlisted.
 */
export function validateRedirectUrl(candidate: unknown, allowedHosts: readonly string[]): string | null {
  if (typeof candidate !== "string") return null;
  try {
    const u = new URL(candidate);
    if (u.protocol !== "https:") return null;
    if (!allowedHosts.includes(u.hostname)) return null;
    return u.toString();
  } catch {
    return null;
  }
}

/**
 * [ASSUMED] response shape — the brief doesn't specify it. We probe common
 * shapes and fail closed; pin this to the official schema during integration.
 */
function extractRedirect(body: any): unknown {
  return body?.data?.attributes?.["redirect-url"] ?? body?.data?.attributes?.redirectUrl
    ?? body?.redirectUrl ?? body?.url ?? body?.data?.url;
}

@Injectable()
export class EvenbeterSessionService {
  private readonly log = new Logger("EvenbeterSession");
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  async createSession(player: { id: string; nickname: string; currency: string }): Promise<{ url: string }> {
    const cfg = this.config.evenbeter;
    if (!cfg.sessionConfigured) {
      throw new ServiceUnavailableException("Evenbeter is not configured in this environment.");
    }
    if (!this.config.currencies.enabled.includes(player.currency)) {
      throw new ServiceUnavailableException("Your wallet currency is not enabled for poker.");
    }
    const req = buildSessionRequest(cfg, player);
    // [ASSUMED] transport: form-encoded params with `sign` header. Confirm with the provider.
    const res = await fetch(req.url, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", sign: req.sign },
      body: new URLSearchParams({ ...req.params }).toString(),
      signal: AbortSignal.timeout(10_000),
    }).catch((err: Error) => {
      this.log.error(`session request failed: ${err.message}`);
      throw new BadGatewayException("Poker provider is unreachable.");
    });
    const body = await res.json().catch(() => null);
    if (!res.ok) {
      this.log.error(`session request rejected: HTTP ${res.status}`);
      throw new BadGatewayException("Poker provider rejected the session request.");
    }
    const url = validateRedirectUrl(extractRedirect(body), cfg.allowedRedirectHosts);
    if (!url) {
      this.log.error("session response missing or disallowed redirect URL");
      throw new BadGatewayException("Poker provider returned an invalid launch URL.");
    }
    return { url };
  }
}
