/**
 * Evenbeter (formerly EvenBet Gaming) Seamless Wallet contract.
 *
 * ┌──────────────────────────────────────────────────────────────────────────┐
 * │ CONFIRM AGAINST OFFICIAL DOCS + TEST VECTORS BEFORE PRODUCTION.          │
 * │ Items marked [ASSUMED] were not in the integration brief and are          │
 * │ isolated here so they can be corrected in one place.                      │
 * └──────────────────────────────────────────────────────────────────────────┘
 *
 * From the brief (treated as specified):
 *   - Callbacks: GetBalance, GetCash, ReturnCash, Rollback
 *   - Header `sign` = SHA256(raw JSON body + Seamless Key)
 *   - Response: { balance, errorCode, errorDescription }, amounts in integer minor units
 *   - Error codes 0..6 below
 *
 * [ASSUMED] Request field names: userId, currency, amount, transactionId,
 *           referenceTransactionId, and `method` (when all callbacks share one URL).
 * [ASSUMED] Callbacks may arrive either at one URL with `method` in the body or
 *           at /<method>; both are accepted.
 * [ASSUMED] Amounts arrive as JSON integers (not strings).
 * [ASSUMED] Business errors are reported with HTTP 200 + errorCode.
 */
import { z } from "zod";

export const PROVIDER = "evenbeter";

export enum EvenbeterErrorCode {
  OK = 0,
  INVALID_SIGNATURE = 1,
  PLAYER_NOT_FOUND = 2,
  INSUFFICIENT_FUNDS = 3,
  INVALID_REQUEST = 4,
  REFERENCE_NOT_FOUND = 5,
  REFERENCE_INCOMPATIBLE = 6,
}

export const CALLBACK_METHODS = ["GetBalance", "GetCash", "ReturnCash", "Rollback"] as const;
export type CallbackMethod = (typeof CALLBACK_METHODS)[number];

export function parseMethod(v: unknown): CallbackMethod | null {
  if (typeof v !== "string") return null;
  const hit = CALLBACK_METHODS.find((m) => m.toLowerCase() === v.toLowerCase());
  return hit ?? null;
}

const id = z.string().min(1).max(128);
const amount = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

const base = z.object({
  method: z.string().optional(),
  userId: id,
  currency: z.string().regex(/^[A-Z]{3}$/),
});

export const CallbackSchemas = {
  GetBalance: base.passthrough(),
  GetCash: base.extend({ amount, transactionId: id }).passthrough(),
  ReturnCash: base.extend({ amount, transactionId: id }).passthrough(),
  Rollback: base.extend({
    referenceTransactionId: id,
    transactionId: id.optional(),
    amount: amount.optional(),
  }).passthrough(),
} as const;

export interface CallbackResponse {
  balance: number;
  errorCode: EvenbeterErrorCode;
  errorDescription: string;
}

/**
 * Session-creation signature.
 *
 * [ASSUMED] canonicalization: parameter values ordered by key name (ASCII),
 * concatenated without separators, secret key appended, SHA256 hex digest.
 * The brief says "documented parameter ordering" — replace `orderedKeys` /
 * concatenation if the official spec differs, and add its test vector to
 * test/evenbeter-session.test.ts.
 */
export function sessionSignaturePayload(params: Record<string, string>, secretKey: string): string {
  const orderedKeys = Object.keys(params).sort();
  return orderedKeys.map((k) => params[k]).join("") + secretKey;
}
