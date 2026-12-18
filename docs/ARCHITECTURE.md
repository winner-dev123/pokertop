# PokerTop architecture

## Shape

A pnpm monorepo containing a **modular monolith** API, a Next.js client and a shared contract package.
There are no microservices yet; module boundaries are kept clean so services can be split out later.

```
packages/shared   @pokertop/shared — pure TS, no runtime deps
  money.ts             integer minor units, currency registry, exact formatting
  blendshapes.ts       canonical 52 ARKit blendshape names (wire order)
  animation-protocol   81-byte binary face/head frame codec + JSON control messages
  one-euro-filter.ts   adaptive smoothing for tracking
  avatar.ts            AvatarConfig schema + sanitizer (untrusted input → rig-safe)
  arenas.ts            arena catalog

apps/api          NestJS 12 + PostgreSQL (pg)
  wallet/              ledger + balances (money; no dependency on presentation code)
  evenbeter/           Seamless Wallet callbacks, session launch
  auth/ players/       JWT sessions, player records (guest login is dev-only)
  avatar/              avatar config storage
  rooms/ realtime/     sandbox rooms, WebSocket animation relay
  pairing/             mobile-camera pairing tokens + device revocation

apps/web          Next.js 16 + React Three Fiber client
```

## Failure isolation (requirement: tracking/rendering faults must never touch money or gameplay)

- **Money path**: `evenbeter/seamless-*` → `wallet/` → Postgres. It imports nothing from realtime, avatar or pairing.
- **Presentation path**: `realtime/`, `pairing/`, `avatar/`. They never import `wallet/`. Animation frames are validated, stamped and relayed; nothing in them is ever interpreted as a game action.
- **Gameplay** stays on Evenbeter. The 3D table has no poker authority, so its action buttons stay disabled until a provider table-state API exists.

## Money invariants (enforced in layers)

1. Amounts are safe integers in minor units: validated at the edge (zod), in the service (`isValidMinorAmount`), and on read (BIGINT parser throws if the value is outside the safe-integer range).
2. Each mutation is one transaction: lock the wallet row (`FOR UPDATE`), check idempotency, check funds, update the balance, append a ledger entry.
3. DB constraints: `balance >= 0`, `balance_after >= 0`, unique `(provider, provider_tx_id)`, at most one rollback per reference.
4. The ledger is append-only (triggers reject UPDATE, DELETE and TRUNCATE).
5. Reconciliation: Σ ledger deltas = wallet balance. `ReconciliationService` runs this every `RECONCILIATION_INTERVAL_MS` (default 15 min; `0` disables), logs `evt=ledger.mismatch` at ERROR, and shows the last result in `/api/health`.
6. Responsible gaming: stake limits and exclusions are checked inside the same locked transaction as the debit (see `responsible-gaming/`).

`test/seamless-wallet.test.ts` runs these against real Postgres, including 60 concurrent debits. A mutation check confirms the suite fails if the row lock is removed.

## Realtime animation protocol

- Transport: WebSocket `/realtime`. JSON text frames carry control messages; binary frames carry animation.
- Auth: the first message is `{type:"auth", token}` (player) or `{type:"pair", pairingToken}` (phone). A 5 s deadline applies. Tokens are never sent in the URL.
- Frame: version, flags, slot, seq, timestamp, tracking status, animation state, quaternion (int16×4), gaze (int8×2), 52 blendshapes (uint8). 81 bytes total; about 2 KB/s per player at 25 Hz.
- Server guarantees:
  - The slot is overwritten from the authenticated connection, so a client cannot animate another player's avatar.
  - Frames are structurally validated; repeated invalid frames close the connection.
  - Per-source sequence check drops stale frames; the server then re-sequences per slot so receivers see one stream even when the owner switches between desktop webcam and phone.
  - Token-bucket rate limit (35/s, burst 10) per connection.
  - Backpressure: a backed-up receiver gets frames dropped, not queued (latest state wins).
  - Room policy `facialTrackingAllowed=false` (standardized-expression mode for competitive play) and per-player sharing opt-out both mean frames are never forwarded to others.
  - Heartbeat ping every 15 s; dead peers are terminated and their seats freed.
- Paired phone: single-use, 2-minute token stored as a SHA-256 hash, publish-only, revocable (`DELETE /api/pairing/devices`). Frames go to the owner, and to the room if sharing is allowed. **Video never leaves the phone.**

## Scaling notes (not yet needed)

Pairing tokens, the player→connection map and room membership are in-process. Before running more than one API instance, move them to Redis (pairing: `SET NX PX` + `GETDEL`; rooms: pub/sub fan-out or sticky routing by room). WebRTC DataChannels can replace WS fan-out for lower latency later; the frame codec is transport-agnostic.

## Privacy

- Face inference runs on-device (MediaPipe in the browser). Raw video is never uploaded.
- The server keeps no history of frames; each frame is relayed and discarded.
- No emotion, honesty or bluff inference anywhere. The system reproduces visible movement only.
