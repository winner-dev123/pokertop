import { Inject, Injectable, Logger } from "@nestjs/common";
import { APP_CONFIG, type AppConfig } from "../config/config.js";
import { canonicalJson, hexDigestEquals, sha256Hex } from "../common/crypto.js";
import { type WalletFailure, type WalletOutcome, WalletService } from "../wallet/wallet.service.js";
import {
  type CallbackMethod, CallbackSchemas, type CallbackResponse, EvenbeterErrorCode as E, PROVIDER,
} from "./evenbeter.contract.js";

const FAILURE_CODES: Record<WalletFailure, E> = {
  PLAYER_NOT_FOUND: E.PLAYER_NOT_FOUND,
  WALLET_NOT_FOUND: E.INVALID_REQUEST, // player exists but has no wallet in that currency
  PLAYER_BLOCKED: E.INVALID_REQUEST, // suspended / closed: no new stakes
  RG_EXCLUDED: E.INVALID_REQUEST, // self-exclusion or cool-off in force
  RG_LIMIT_REACHED: E.INVALID_REQUEST, // player-set stake limit; not "insufficient funds"
  INVALID_AMOUNT: E.INVALID_REQUEST,
  INSUFFICIENT_FUNDS: E.INSUFFICIENT_FUNDS,
  TX_CONFLICT: E.INVALID_REQUEST,
  REFERENCE_NOT_FOUND: E.REFERENCE_NOT_FOUND,
  REFERENCE_INCOMPATIBLE: E.REFERENCE_INCOMPATIBLE,
  ALREADY_ROLLED_BACK: E.REFERENCE_INCOMPATIBLE,
};

const DESCRIPTIONS: Record<E, string> = {
  [E.OK]: "",
  [E.INVALID_SIGNATURE]: "Invalid signature",
  [E.PLAYER_NOT_FOUND]: "Player not found",
  [E.INSUFFICIENT_FUNDS]: "Insufficient funds",
  [E.INVALID_REQUEST]: "Invalid request parameters",
  [E.REFERENCE_NOT_FOUND]: "Reference transaction does not exist",
  [E.REFERENCE_INCOMPATIBLE]: "Reference transaction has incompatible data",
};

export function response(code: E, balance = 0, detail?: string): CallbackResponse {
  return { balance, errorCode: code, errorDescription: detail ? `${DESCRIPTIONS[code]}: ${detail}` : DESCRIPTIONS[code] };
}

@Injectable()
export class SeamlessWalletService {
  private readonly log = new Logger("EvenbeterWallet");

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly wallet: WalletService,
  ) {}

  /** SHA256(raw body bytes + Seamless Key), compared in constant time. */
  verifySignature(rawBody: Buffer | undefined, signHeader: string | undefined): boolean {
    const key = this.config.evenbeter.seamlessKey;
    if (!key || !rawBody || !signHeader) return false;
    const expected = sha256Hex(Buffer.concat([rawBody, Buffer.from(key, "utf8")]));
    return hexDigestEquals(expected, signHeader.trim());
  }

  /** Signature must already be verified. Never throws for business errors. */
  async handle(method: CallbackMethod, body: unknown): Promise<CallbackResponse> {
    const parsed = CallbackSchemas[method].safeParse(body);
    if (!parsed.success) {
      return response(E.INVALID_REQUEST, 0, parsed.error.issues.map((i) => i.path.join(".") || i.message).join(", "));
    }
    const req = parsed.data as Record<string, any>;
    const currency: string = req.currency;
    if (!this.config.currencies.enabled.includes(currency)) {
      return response(E.INVALID_REQUEST, 0, "currency not enabled");
    }
    const started = Date.now();
    let outcome: WalletOutcome;
    // Fingerprint only the fields that define the financial effect.
    const payloadHash = sha256Hex(canonicalJson({
      method, userId: req.userId, currency, amount: req.amount,
      transactionId: req.transactionId, referenceTransactionId: req.referenceTransactionId,
    }));

    switch (method) {
      case "GetBalance":
        outcome = await this.wallet.getBalance(req.userId, currency);
        break;
      case "GetCash":
        outcome = await this.wallet.debit({
          provider: PROVIDER, playerId: req.userId, currency, amount: req.amount,
          providerTxId: req.transactionId, payloadHash, metadata: providerMetadata(req),
        });
        break;
      case "ReturnCash":
        outcome = await this.wallet.credit({
          provider: PROVIDER, playerId: req.userId, currency, amount: req.amount,
          providerTxId: req.transactionId, payloadHash, metadata: providerMetadata(req),
        });
        break;
      case "Rollback":
        outcome = await this.wallet.rollback({
          provider: PROVIDER, playerId: req.userId, currency,
          providerTxId: req.transactionId ?? null, referenceTxId: req.referenceTransactionId,
          amount: req.amount ?? null, payloadHash, metadata: providerMetadata(req),
        });
        break;
    }

    const res = outcome.ok
      ? response(E.OK, outcome.balance)
      : response(FAILURE_CODES[outcome.reason], outcome.balance, outcome.detail);
    // Structured audit log: no secrets, no raw body.
    this.log.log(JSON.stringify({
      evt: "evenbeter.callback", method, userId: req.userId, currency, amount: req.amount,
      tx: req.transactionId, ref: req.referenceTransactionId, errorCode: res.errorCode,
      duplicate: outcome.ok ? outcome.duplicate : undefined, reason: outcome.ok ? undefined : outcome.reason,
      ms: Date.now() - started,
    }));
    return res;
  }
}

/** Keep non-financial provider context (table/tournament ids etc.) for audit, bounded in size. */
function providerMetadata(req: Record<string, unknown>): Record<string, unknown> {
  const skip = new Set(["userId", "currency", "amount", "transactionId", "referenceTransactionId", "method"]);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(req)) {
    if (skip.has(k) || k.length > 64) continue;
    if (typeof v === "string" ? v.length <= 256 : typeof v === "number" || typeof v === "boolean") out[k] = v;
  }
  return out;
}
