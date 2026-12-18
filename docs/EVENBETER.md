# Evenbeter integration — status and open questions

PokerTop integrates Evenbeter (formerly EvenBet Gaming) using the **Seamless Wallet** model:
Evenbeter is authoritative for poker (rules, RNG, dealing, table state, tournaments, rake);
PokerTop is authoritative for identity, wallet balances, the ledger, avatars and presentation.

## Implemented

| Piece | Location | Notes |
|---|---|---|
| Callback endpoint | `POST /api/evenbeter/wallet` and `POST /api/evenbeter/wallet/:method` | Both routing styles are accepted until the provider confirms one |
| Signature check | `SeamlessWalletService.verifySignature` | `SHA256(raw body bytes + Seamless Key)`, hex, constant-time compare, checked **before** business logic, against raw bytes (`rawBody: true`) |
| GetBalance / GetCash / ReturnCash / Rollback | `seamless-wallet.service.ts` → `wallet.service.ts` | Integer minor units, row lock (`SELECT … FOR UPDATE`), negative balances blocked in both app and DB |
| Idempotency | `ledger_provider_tx_uq` unique index + in-lock lookup | A replay with the same payload returns success with the current balance and no mutation. Reusing a transaction id with a **different** payload returns code 4 and logs a warning |
| Rollback rules | `WalletService.rollback` | Only `GET_CASH` can be reversed; player, currency and (when sent) amount must match; a transaction can be reversed only once (`ledger_single_rollback_uq`) |
| Error codes 0–6 | `evenbeter.contract.ts` | Business errors return HTTP 200 + `errorCode` |
| Immutable ledger | trigger `ledger_no_update` / `ledger_no_truncate` | UPDATE, DELETE and TRUNCATE all raise errors |
| Reconciliation | `WalletService.findLedgerMismatches()` | Checks wallet balance = Σ ledger deltas. Not yet scheduled or exposed through an admin API |
| IP allowlist | `EVENBETER_ALLOWED_IPS` | Required in production; needs `TRUST_PROXY=1` behind a load balancer |
| Session launch | `POST /api/evenbeter/session` | Builds `POST {base}/api/web/v2/app/users/{userId}/session?clientId=…` with `userId, nick, lang, currency, authType` and a SHA256 signature. Redirect URL must be https on an allowlisted host. Returns 503 until configured |
| Responsible gaming | `responsible-gaming/`, `/api/responsible-gaming` | Rolling day/week/month **stake limits** (net of rollbacks), checked inside the locked GetCash transaction so concurrent stakes can't jointly exceed a limit. Tightening applies immediately; loosening waits 24 h. **Cool-off / self-exclusion** (24h → permanent) is append-only and can't be undone from the app. Suspended, closed or excluded players are refused GetCash (code 4 with a reason), but **ReturnCash always succeeds** so funds are never trapped |

## Must be confirmed with Evenbeter before production

All of these are isolated in [`apps/api/src/evenbeter/evenbeter.contract.ts`](../apps/api/src/evenbeter/evenbeter.contract.ts) and `session.service.ts`, each marked `[ASSUMED]`.

1. **Callback field names**: `userId`, `currency`, `amount`, `transactionId`, `referenceTransactionId`, `method`.
2. **Routing**: one URL with a `method` field, or one URL per method.
3. **Amount encoding**: JSON integer or string; the minor-unit exponent per currency.
4. **Session signature canonicalization**: currently values sorted by key, concatenated, secret appended, SHA256 hex. **Get an official test vector** and add it to `test/unit.test.ts`.
5. **Session transport**: form body vs. JSON vs. query string; where `sign` goes; the `authType` values.
6. **Session response shape**: we probe `data.attributes["redirect-url"]`, `redirectUrl` and `url`, and fail closed.
7. **Duplicate and conflict semantics**: the expected response for a duplicate `transactionId` (we return success with the current balance) and for a conflicting reuse (we return 4).
8. **Rollback of unknown references**: some providers expect success here (the debit may never have landed). We return 5, per the brief.
9. **Rollback eligibility**: can ReturnCash ever be rolled back? We refuse it (6).
10. **Retry policy**: the brief says GetCash retries once after 1 s, ReturnCash every 30 s for 2 days, and GetBalance/Rollback never. Don't rely on retries for recovery; run reconciliation.
11. **Table-state / gameplay API**: needed for the custom 3D table. Until it exists, the 3D table is a **sandbox** (presence + avatars only) and real play opens the official Evenbeter client.

## Still to build

- Scheduled reconciliation job + alerting; provider-side transaction report import
- Payment-provider deposits and withdrawals (`DEPOSIT`/`WITHDRAWAL` ledger kinds already exist)
- Provider certification test suite run against their staging environment
- Secret manager integration (Vault / cloud KMS) instead of env vars; fixed egress IPs
