# PokerTop — Beyond the Table

Immersive multiplayer 3D poker: customizable digital humans, live facial motion capture from a webcam or a paired phone, cinematic arenas, and real-money poker through Evenbeter's Seamless Wallet.

> **Status: Milestone 1 (foundation).** See [What exists today](#what-exists-today). Real-money operation also requires licensing, KYC/AML, payment providers and provider certification, none of which are in place.

## Quick start

Requirements: Node ≥ 20, pnpm, PostgreSQL 17 (or `docker compose up -d`).

```bash
pnpm install
pnpm --filter @pokertop/shared build

# API
cp apps/api/.env.example apps/api/.env   # set DATABASE_URL and AUTH_JWT_SECRET
pnpm --filter @pokertop/api build
pnpm dev:api                              # http://localhost:4000/api (migrations run on boot)

# Web
cp apps/web/.env.example apps/web/.env.local
pnpm dev:web                              # http://localhost:3000
```

Tests:

```bash
pnpm --filter @pokertop/shared test
TEST_DATABASE_URL=postgres://user@localhost:5432/pokertop_test pnpm --filter @pokertop/api test
pnpm --filter @pokertop/web test
```

The API integration tests **drop and recreate the `public` schema** of `TEST_DATABASE_URL`, so point it at a dedicated, throwaway database. Without it they are skipped, with a warning.

## Accounts

Sign-up (`POST /api/auth/register {email, password}`) needs only an email and a password (10+ characters). The player is signed in immediately; no confirmation email is sent. A nickname is derived from the email (e.g. `ace.player@…` → `aceplayer`; there is no rename screen yet); a duplicate email returns 409. Sign-ups are rate-limited per IP.

> **Before real-money play:** age and country checks were removed from sign-up. They must be enforced at the deposit / KYC step (e.g. by the payment or identity provider) before any real-money feature goes live. `date_of_birth` and `country` remain as nullable columns for that.

Email is still used for **password reset** only:

- **Development (no mail server):** with `SMTP_URL` unset, emails go to a **dev outbox**: the link is printed in the API log and listed at `GET /api/dev/outbox`.
- **Real delivery:** set `SMTP_URL` (e.g. `smtps://user:pass@smtp.yourprovider.com:465`) and `MAIL_FROM` (an address on a domain you've authenticated with SPF/DKIM/DMARC, or messages will land in spam). The outbox endpoint then returns 404. Production refuses to boot without `SMTP_URL`.

**Password reset:** "Forgot password?" on the sign-in page → `POST /api/auth/forgot-password` emails a link to `/reset-password?token=…` (1 h, single-use, only SHA-256 hashes stored; the response never reveals whether an email is registered; 3 emails per address per 15 minutes) → `POST /api/auth/reset-password {token, password}`. A reset signs out every existing session (each JWT carries the player's `session_epoch`, which the reset increments), marks the email as confirmed, and sends a "password was changed" notice. Suspending a player also ends their sessions immediately.

## Deployment

Both apps run on Vercel (team `winner-dev123s-projects`), connected to this GitHub repo: every push to `main` redeploys them.

| | Project | URL | Settings |
|---|---|---|---|
| Web | `pokertop` (root `apps/web`) | https://pokertop-pink.vercel.app | `apps/web/vercel.json`; env `NEXT_PUBLIC_API_URL` (build-time) |
| API | `pokertop-api` (root `apps/api`) | https://pokertop-api.vercel.app | `apps/api/vercel.json`; one Vercel Function (`api/index.mjs` → `src/serverless.ts`, an `http.Server` that also accepts the `/realtime` WebSocket; max 300 s per connection) |
| Database | Neon Postgres `pokertop-db` (free, Vercel Marketplace, us-west-2) | — | `DATABASE_URL` on the API project |

API env (Vercel, production): `NODE_ENV=production`, `NODEJS_HELPERS=0` (keeps the raw request body for signature checks), `DATABASE_URL`, `AUTH_JWT_SECRET`, `TRUST_PROXY=true`, `WEB_ORIGIN` / `PUBLIC_WEB_URL` = the web URL. Migrations run automatically when an instance starts.

**Realtime on serverless:** WebSockets run on the Vercel Function itself. Connections last up to 300 s and the client reconnects transparently; presence, pairing codes and play tables are in Postgres and instances relay to each other with `LISTEN/NOTIFY` (see `docs/ARCHITECTURE.md`). `DATABASE_URL_UNPOOLED` (optional) sets the direct connection used for LISTEN; with Neon it is derived from `DATABASE_URL` by dropping `-pooler` from the host. Rate limits are per instance. `NEXT_PUBLIC_REALTIME=off` on the web build turns live features off.

Optional `SMTP_URL` + `MAIL_FROM` on the API enable password-reset emails; without them the API runs and simply doesn't send email.

## Character models (art pipeline)

Players pick a character in the Character Studio. Models live in `apps/web/public/avatars/<id>.glb` and are listed in `packages/shared/src/avatar-models.ts` (only catalog ids are accepted by the API).

Convert an FBX (e.g. a Meshy AI export, with its `_normal` / `_roughness` / `_metallic` / `_emission` PNGs next to it):

```bash
pnpm --filter @pokertop/asset-pipeline avatar -- --in path/to/model.fbx --out apps/web/public/avatars/my-id.glb --head 0.01,1.54,0.14
# --head x,y,z   nose-tip position (metres, in the 1.70 m output). The head keeps full source detail.
# other options: --triangles 250000  --error 0.0004  --color-texture 2048  --texture 1024  --min-roughness 0.45  --yaw 180
```

Faces are where mesh reduction shows first, so the converter keeps the head (a sphere around `--head`) at near-full source detail and only reduces the body and clothes, with UV seams locked so the skin texture can't tear. Run once without `--head` to get the output, measure the nose tip (the front-most point of the face), then convert again with it. Typical result: 2.5–4 MB per character. Add an entry to `AVATAR_MODELS` with `face: { x, eyeY, noseZ }` (eye height ≈ nose tip y + 0.04) so the Studio's Face view frames it.

**Sharper eyes, clean teeth (optional, used for the bundled characters).** Meshy textures are 2048 px for the whole body, which leaves only ~5–11 px per cm around the eyes. Before converting, the base color can be AI-upscaled to 4096 px with Real-ESRGAN (`realesr-general-x4v3`, runs on CPU in under a minute), and painted teeth recoloured clean white:

```bash
# one-time: python -m venv esr-venv && esr-venv/bin/pip install torch spandrel pillow numpy  (CPU build of torch is fine)
python -I tools/asset-pipeline/src/upscale-texture.py model_texture.png up.png realesr-general-x4v3.pth --size 4096
node tools/asset-pipeline/src/whiten-teeth.mjs --glb apps/web/public/avatars/my-id.glb --texture up.png --out up-white.png \
  --mouth <nose x>,<nose y − 0.042>,<nose z − 0.013> --debug teeth-check.png   # check the before/after/mask strip
pnpm --filter @pokertop/asset-pipeline avatar -- --in path/to/model.fbx --out apps/web/public/avatars/my-id.glb \
  --head <nose> --base-color up-white.png --color-texture 4096 --sharpen 0
```

Upscaled detail is reconstructed by the model, not recovered — always compare a close-up before shipping. `whiten-teeth` only touches bright, unsaturated texels in the UV islands around `--mouth` (lips and gums are left alone) and keeps a hint of shading so the smile still has depth; with a closed mouth it leaves the texture unchanged. This raises a character to roughly 5–6 MB.

**Blotchy skin, seams and specks (used for Everyday Casual).** Some AI textures have dark smudges, mismatched seams and stray blue/grey specks on the face. Run on the upscaled texture, before converting:

```bash
node tools/asset-pipeline/src/smooth-skin.mjs --glb apps/web/public/avatars/my-id.glb --texture up.png --out up-smooth.png \
  --nose <nose> --normal model_texture_normal.png --normal-out normal-smooth.png [--mirror-eye +x --mirror-radius 1.7]
pnpm --filter @pokertop/asset-pipeline avatar -- --in path/to/model.fbx --out apps/web/public/avatars/my-id.glb \
  --head <nose> --base-color up-smooth.png --normal normal-smooth.png --color-texture 4096 --sharpen 0 --fix-slivers 48 \
  ["--smooth-eyes=<x,y,z>;<x,y,z>"]
```

`smooth-skin` gives every head texel its 3D position and evens out the skin tone on the surface (so it works across UV seams), keeping eyes, lashes, brows, lips and hair as they are and fine skin detail on top; it also flattens the normal map over the corrected skin and recolours tiny/misbaked atlas islands from the surface around them in 3D. `--fix-slivers` (converter) handles what a texture can't: tiny triangles packed edge to edge with unrelated ones get their UVs collapsed onto their own texel (or a dedicated 8×8 block), so texture filtering can't blend in e.g. denim next to skin.

**A badly painted eye.** If one eye came out wrong (Everyday Casual's screen-right eye had a grey ring iris), `--mirror-eye +x` (or `-x`) in `smooth-skin` replaces that eye with a mirror image of the other one; `--mirror-radius` sets how far around the eye is replaced (in eye radii). Models sculpted with closed eyes and open eyes only painted on show a dark crease under each eye; the converter's `--smooth-eyes` takes both eye centres (output metres, e.g. `-0.021,1.564,0.094;0.039,1.564,0.092` for Everyday Casual) and smooths that crease out of the geometry. Near those eyes, `--fix-slivers` also colours repaired triangles from their mesh neighbours and repaints small grey/dark flakes. Write the option with `=` (`"--smooth-eyes=..."`): a value starting with `-` is otherwise read as an option.

**Scans and multi-material models.** Photoscanned people and GLB characters with several materials (separate skin, clothes, hair, accessories) go through `mesh-to-avatar-glb` instead. It keeps one primitive per material, bakes node transforms, scales the figure to `--height` with feet on the floor, reduces it to a triangle budget with a tight error bound (so faces survive) and writes WebP textures. A GLB brings its own textures; an FBX needs a small JSON naming the maps per material (`"*"` matches any material):

```bash
cd tools/asset-pipeline
node --max-old-space-size=12288 src/mesh-to-avatar-glb.mjs --in model.glb --out my-id-src.glb
node --max-old-space-size=12288 src/mesh-to-avatar-glb.mjs --in scan.fbx --maps maps.json --height 1.78 --out my-id-src.glb
# maps.json: { "Body_LOD0": { "baseColor": "Color_8K.jpg", "normal": "Normal_8K.jpg", "roughness": "Roughness_8K.jpg",
#              "dropMasks": ["Mask-Bag_8K.jpg"] } }
```

`dropMasks` removes a scanned prop (a carried bag) by its mask texture and caps the hole it leaves; `skip: true` drops a whole material and `--exclude <regex>` drops meshes by name. The output is unrigged — add landmarks and run `rig-avatar` on it (below). Scans keep their real height (`--height`); generated characters are 1.70 m including hair.

Set `rigged: true` only for models with a humanoid skeleton (they can then sit at tables and turn their heads), and `faceTracking: true` only if the mesh has ARKit-named blendshapes. Unrigged models show in the Studio and lobby; at tables the player appears with their custom avatar instead.

### Auto-rig: skeleton + ARKit expressions

The source characters are static meshes, so `rig-avatar` adds what tables and face capture need: a 22-bone humanoid skeleton (Mixamo names) with skin weights, and 43 ARKit-named expression shapes on a separate face mesh (jaw/mouth/lips with a cut lip seam, mouth interior and teeth; eyes, brows, cheeks, nose). Because each character is one fused surface (hands welded to the skirt, thigh or cheek), the rig splits it into body / upper-arm / forearm regions, cuts and caps it along their borders so arms can reach the table without dragging fabric, and drapes skirts and gowns over the lap when seated. It works from 2D landmarks in `tools/asset-pipeline/rigs/<id>.json` (see `rigs/README.md` for how they are made):

```bash
cd tools/asset-pipeline
node --max-old-space-size=8192 src/rig-avatar.mjs --in ../../apps/web/public/avatars/my-id.glb --rig rigs/my-id.json --out rigged.glb
node src/render-ortho.mjs rigged.glb check.png                                   # body, front + side
FACE=0.01,1.55 MORPH=jawOpen:0.8,mouthSmileLeft:0.6,mouthSmileRight:0.6 FRONT=1 node src/render-ortho.mjs rigged.glb face.png
```

Run it on a converted model (after the texture steps above), check the renders, then copy it over `apps/web/public/avatars/my-id.glb`. In the app, a rigged character walks in from beside its chair, sits, rests its forearms on the rail with the hands over the felt, then keeps moving like a real player (leaning in, sitting upright, hands on the knees or in the lap, leaning back, crossing and uncrossing the legs — gowns stay uncrossed); on its turn it sits up straight with its hands on the table, and after a win that lifts its morale high (morale comes from chips won and lost only, never from the camera) it pushes its chair back, stands with a raised fist and sits down again. It breathes, follows head tracking (neck 35% / head 65%) and plays camera expressions. Limits: eyes are painted on (blink and squint fold the lids, there is no eyeball rotation), the mouth interior is approximate, and very wide jaw values show faint stretch lines on the neck.

## Back office (staff)

`/admin` in the web app, backed by `/api/admin/*`. Visible only to players holding a staff role; the lobby shows a "Back office" link for them.

Roles are granted **only from the server command line** (never through the web):

```bash
pnpm --filter @pokertop/api build
pnpm --filter @pokertop/api staff grant you@example.com admin "Initial owner"
pnpm --filter @pokertop/api staff list
pnpm --filter @pokertop/api staff revoke someone@example.com finance "Left the team"
```

| Role | Can |
|---|---|
| support | Search players; view profile, wallets, transactions, responsible-gaming status, staff history; suspend / reactivate |
| finance | View players; credit/debit balances; run the ledger check |
| admin | Everything above, plus close accounts and read the global audit log |

Rules enforced by the API (and covered by tests):
- Every action needs a 5–500 character reason and is written to `admin_audit_log` in the same transaction. The table is append-only at the database level.
- Balance adjustments go through the ledger as `ADJUSTMENT` entries, carry an idempotency key (a double-submit applies once), can't make a balance negative, and are capped at `ADMIN_MAX_ADJUSTMENT_MINOR` each (default 1,000,000 = 10,000.00).
- Staff can't act on their own account. A self-excluded player's status can't be changed by staff. Closing requires a zero balance and is final.
- Suspending or closing signs the player out everywhere. Role changes take effect on the next request.
- `/api/health` now reports only ledger pass/fail; mismatch details are in the back office.

## Repository

| Path | What |
|---|---|
| `packages/shared` | Contracts shared by client and server: money, blendshapes, binary animation protocol, One Euro filter, avatar schema, arenas |
| `apps/api` | NestJS API: wallet + ledger, Evenbeter Seamless Wallet + session launch, auth, avatars, rooms, realtime relay, mobile pairing, play-chip Hold'em tables |
| `apps/web` | Next.js + React Three Fiber client: lobby, character studio, 3D table, face tracking, mobile capture page |
| `docs/ARCHITECTURE.md` | Boundaries, money invariants, realtime protocol, privacy |
| `docs/EVENBETER.md` | Integration status and the questions to resolve with Evenbeter |

## What exists today

| Area | Status |
|---|---|
| Accounts | Email + password signup with immediate sign-in, login, password reset by email (signs out other sessions). Age/country checks still to be added at the deposit/KYC step. Dev guest login is off in production |
| Wallet + ledger | Evenbeter Seamless Wallet callbacks (signatures, idempotency, rollback rules), append-only ledger, scheduled reconciliation |
| Responsible gaming | Rolling stake limits (tighten now, loosen after 24 h), cool-off/self-exclusion; payouts never blocked |
| Evenbeter session launch | Implemented; signature canonicalization and response shape **unconfirmed** (see `docs/EVENBETER.md`) |
| 3D client | Lobby, character studio, live play-chip table (Manhattan Penthouse, The Underground, fallback for other arenas): players and bots walk in and sit, real cards/chips/pot/dealer button, 5 camera modes (cinematic follows your seat), quality settings |
| Face capture | On-device MediaPipe tracking, One Euro smoothing, calibration, phone pairing by QR; expressions and head turns stream to everyone at the table (per-player opt-out; off in standardized-expression rooms). Verified end to end with synthetic frames across two API instances. **Not yet tested with a real camera/phone** |
| Avatars | 12 characters (photoscanned and generated), auto-rigged with skeleton + 43 ARKit expressions; new players start as Everyday Casual and bots get one of them. The procedural avatar stays selectable in the studio |
| Poker gameplay in 3D | Play-chip No-Limit Hold'em, server-authoritative: sit with a buy-in, fold/check/call/bet/raise/all-in with sizing presets and a 20 s clock, side pots, showdown, bots in empty chairs, sit out / top up / stand up. Free play chips (25,000 start, hourly refill below 5,000) are separate from the wallet. Real-money play opens the Evenbeter client |
| Back office | Staff roles (CLI-granted), player search/detail, suspend/reactivate/close, audited idempotent balance adjustments, global audit log, ledger check |
| Not started | Payments (deposit/withdrawal), KYC, staff two-factor sign-in, tournaments, friends, rankings, chat/voice, notifications |
