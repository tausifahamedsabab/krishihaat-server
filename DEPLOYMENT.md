# Deployment — Vercel (frontend + backend) + MongoDB Atlas

Two separate Vercel projects are deployed from two repositories:

| Vercel project | Repository | Entry |
|---|---|---|
| API (backend) | `krishihaat-server` | `api/index.js` (serverless Express) |
| Web (frontend) | `krishihaat-client` | Next.js App Router |

Nothing is deployed automatically by this document; every step below is manual.

## Backend Vercel project (this repository)

- Import the repository as a new Vercel project with the **root directory at the
  repository root**. `vercel.json` supplies the build command (`npm run build`),
  the function configuration and the rewrite that sends every path to the
  Express app.
- **Framework Preset must be "Other"**, not "Express". `vercel.json` sets
  `"framework": null` (the documented way to select Other) to override the
  project setting. The Express preset auto-detects `src/app.ts` and requires it
  to default-export a function or server; this project instead exposes the app
  as a named export (`export const app`) and adapts it in `api/index.js`
  (`export default async function handler`). With the Express preset, requests
  fail with: `Invalid export found in module "/var/task/src/app.js". The
  default export must be a function or server.` If the dashboard still shows
  the Express preset, change it to Other as well.
- The catch-all rewrite (`/(.*)` → `/api`) only selects the `api/index.js`
  function; Vercel does not change the path the function observes
  (`req.url`) for plain rewrites (only an explicit `request.path` transform
  would), so Express keeps matching the original `/api/...` paths, including
  `/api/health`, `/api/auth/*`, payment callbacks and
  `/api/cron/preorder-expiry`.
- The Express app is exported from `api/index.js`; there is **no `app.listen`**
  in serverless. The MongoDB connection and Better Auth instance are created
  lazily once per warm instance and reused (idempotent initializers).
- Node.js version: 20.x or 22.x (`engines` requires >= 20.19).
- The static build step for the Other preset expects an output directory
  (default `public`), so this backend-only project ships a tracked, harmless
  `public/.gitkeep`. It deliberately contains no `index.html`: static files are
  served before the catch-all rewrite, so an `index.html` would intercept the
  root path instead of the Express app. Do **not** set the Output Directory to
  `dist` — compiled backend files must never be served as static assets.
- No background process runs. The preorder expiry sweep is a Vercel Schedule
  (see below), not `setInterval`.

### Environment variables (names only — set values in the Vercel dashboard)

Required:

| Name | Purpose |
|---|---|
| `NODE_ENV` | `production` |
| `MONGODB_URI` | Atlas connection string (include the database name) |
| `BETTER_AUTH_SECRET` | Long random signing secret |
| `BETTER_AUTH_URL` | Public https URL of this API project |
| `CLIENT_URL` | Public https URL of the frontend project |
| `SERVER_URL` | Public https URL of this API (SSLCommerz callbacks; old `SERVER_PUBLIC_URL` still accepted) |
| `CRON_SECRET` | Random secret for the cron endpoint |

Conditionally required / optional:

| Name | Purpose |
|---|---|
| `AUTH_COOKIE_SAME_SITE` | `lax` (default) or `none` for cross-site cookies |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Google OAuth (both or neither) |
| `IMGBB_API_KEY` | Batch image uploads |
| `SSLCOMMERZ_STORE_ID`, `SSLCOMMERZ_STORE_PASSWORD` | Payments |
| `SSLCOMMERZ_IS_LIVE` | Keep `false` (sandbox) until approved |
| `GEMINI_API_KEY`, `GEMINI_MODEL` | AI assistant |
| `MAINTENANCE_MODE` | `false` normally |

Never commit these values; the `.env.example` file lists names with empty values.

## Vercel Cron

`vercel.json` declares a daily [Vercel Cron](https://vercel.com/docs/cron-jobs):

```json
{
  "crons": [
    { "path": "/api/cron/preorder-expiry", "schedule": "0 2 * * *" }
  ]
}
```

- The endpoint is `GET /api/cron/preorder-expiry`.
- Vercel sends `Authorization: Bearer <CRON_SECRET>` for path targets when the
  `CRON_SECRET` environment variable exists. The endpoint returns `503` when no
  secret is configured and `401` for a missing/wrong token.
- The sweep is database-driven and idempotent: it releases expired preorder
  allocations exactly once (compare-and-swap), returns the stock and reallocates
  it FIFO. Repeated, overlapping or post-restart runs are safe.
- **Hobby plan:** cron jobs run at most once per day, so the schedule is daily.
  Runs can be late or delivered more than once; the sweep handles both, and a
  missed run is caught by the next one. The expiry job is an extra feature: it
  only touches stock-out preorder allocations, never normal PDF orders, so no
  PDF flow depends on it.
- Crons target the current production deployment; no extra project setting is
  needed beyond having `vercel.json` deployed and `CRON_SECRET` configured.

## Frontend Vercel project (client repository)

- Import `krishihaat-client` as a second project (Next.js preset, root = repo).
- Set `NEXT_PUBLIC_API_URL` to the backend https URL **at build time**
  (`NEXT_PUBLIC_*` values are inlined). The client refuses to build in
  production without it and refuses localhost URLs in production.

## MongoDB Atlas

1. Create a cluster and a database user with `readWrite` on the application
   database only.
2. Put the database name in `MONGODB_URI` (e.g. `.../krishihaat?retryWrites=true&w=majority`).
3. Network access: Vercel functions have no fixed outbound IPs, so either
   allow `0.0.0.0/0` with a strong database password, use Vercel Static IPs
   (paid add-on) and allowlist those IPs, or use Atlas Private Link. Do not
   paste the URI anywhere public.
4. No migrations are required: MongoDB/Mongoose indexes are declared in the
   schemas and are kept by the existing collections.

## Google OAuth

In Google Cloud Console, for the OAuth client used by the backend:

- Authorized redirect URI: `<BETTER_AUTH_URL>/api/auth/callback/google`
  (e.g. `https://<api-project>.vercel.app/api/auth/callback/google`).
- Authorized JavaScript origin: the frontend origin (`CLIENT_URL`).
- Put the client id/secret only in the backend project's env vars.

## SSLCommerz checklist (sandbox first)

1. Use sandbox store credentials; keep `SSLCOMMERZ_IS_LIVE=false`.
2. `SERVER_URL` must be the public https API URL so the gateway can POST
   to `/api/payments/callback/{success,fail,cancel,ipn}` (the old
   `SERVER_PUBLIC_URL` name is still read as a fallback).
3. Set the IPN URL in the SSLCommerz panel to `<SERVER_URL>/api/payments/callback/ipn`.
4. Verify each callback is reachable after deployment (a sandbox test payment).
5. Before going live (separate approval required): obtain live credentials,
   update the live IPN URL, set `SSLCOMMERZ_IS_LIVE=true`, and re-run payment
   tests. **Do not switch to live as part of this deployment.**

## Cookies and CORS across the two domains

- `CLIENT_URL` must exactly match the deployed frontend origin (CORS with
  credentials and Better Auth `trustedOrigins`).
- Auth cookies are set by the API domain. If the two projects are on different
  sites (different `*.vercel.app` subdomains are different sites), set
  `AUTH_COOKIE_SAME_SITE=none` (https only) so the browser sends them, and note
  that third-party-cookie blocking may still interfere. The more robust option
  is custom domains under one registrable domain (e.g. `app.example.com` +
  `api.example.com`) with the default `lax`.
- Vercel preview deployments have different URLs: they need their own
  `CLIENT_URL`/`NEXT_PUBLIC_API_URL` to exercise authenticated flows.

## Serverless notes

- File uploads go to ImgBB (no local filesystem). The API JSON body limit is
  1 MB, below Vercel's 4.5 MB request limit.
- Better Auth and AI rate limits are in-memory per instance, so they are
  approximate on serverless (each instance counts separately).
- Payment callbacks (`POST /api/payments/callback/*`) and Better Auth
  (`/api/auth/*`) run through the same function; no long-lived state is needed.

## Legacy batch-enum migration (one-shot, manual approval required)

Production batches seeded before the lowercase status rename still carry
capitalized statuses (`Open`, `Dispatched`, `Delivered`, `Cancelled`) that the
current API never matches. `scripts/migrate-legacy-batch-enums.ts` moves exactly
the batches listed in the private Phase 1 rollback manifest (outside git) to
the lowercase values. It is guarded, dry-run by default, and idempotent-safe:
it refuses to run against any database other than `test`, refuses to write
without `--apply --confirm-target=test`, aborts on any drift from the manifest,
and rolls back already-modified groups if a write fails part-way. It never
deletes documents and never touches orders, payments, users, crops, images or
stock quantities.

```bash
# Dry-run only (read-only): shows planned counts, writes nothing.
npm run migrate:legacy-batch-enums -- --manifest E:\krishihaat-private-backups\<phase-dir>\rollback-manifest.json

# Apply (only after explicit approval and a fresh backup):
npm run migrate:legacy-batch-enums -- --apply --confirm-target=test --manifest E:\krishihaat-private-backups\<phase-dir>\rollback-manifest.json
```

Required environment: `MONGODB_URI` (same variable the server uses; never
printed). Omitting `--confirm-target=test` in apply mode aborts before any
write, as does any count/ID/status drift from the manifest. Interpret the
output as: per-group `from -> to (count)` lines, affected-document total, and
either "Dry-run complete. No writes occurred." or a verified apply summary.
A second apply run aborts in preflight ("already migrated") — that is the
idempotency protection working, not an error to work around. To roll back a
completed migration, apply the guarded inverse updates from the manifest
(`status` back to the capitalized value, filtered by the same IDs), as
documented in the script header. **Manual approval is required before any
`--apply` run; this script never runs automatically at deployment or startup.**

## Legacy image/cropId backfill (one-shot, manual approval required)

Crops and batches seeded before the schema alignment store images in
`imageUrl` and batch crop references in `crop`; current serializers read
`image`/`cropId`, so those records render fallback images. The script
`scripts/migrate-legacy-image-fields.ts` additively copies
`crops.imageUrl -> crops.image` (13), `batches.imageUrl -> batches.image`
(14) and `batches.crop -> batches.cropId` (14). Legacy fields are preserved,
nothing is deleted, and `season` is intentionally not backfilled here. It is
dry-run by default and refuses to write without
`--apply --confirm-target=test`, explicit verified backup paths for both
collections, a BazarDor/`test` identity match, resolvable crop references,
and image assets that exist under the client `public/` directory. A second
run modifies zero documents (already-copied fields are skipped); a different
existing destination value aborts the run.

```bash
# Dry-run only (read-only):
npm run migrate:legacy-image-fields -- --crops-backup <private-backup>\crops.json --batches-backup <private-backup>\batches.json

# Apply (only after explicit approval and verified backups):
npm run migrate:legacy-image-fields -- --apply --confirm-target=test --crops-backup <private-backup>\crops.json --batches-backup <private-backup>\batches.json
```

On partial failure the script rolls back only the fields it added (guarded
`$unset`); the legacy source fields remain untouched throughout, so rollback
is also always possible manually from the verified backups.

## Legacy orders/payments migration (one-shot, manual approval required)

The 6 seeded orders/payments still use pre-alignment fields (`batch`,
`order`, `gatewayValidationId`, statuses `paid`/`validated`).
`scripts/migrate-legacy-orders-payments.ts` migrates exactly the
manifest-listed records: payments `validated -> VALID` with additive
`orderId`/`valId`/`batchId` copies, orders `paid -> confirmed` with additive
`batchId`/`tranId`/`orderType="normal"`/`paymentStatus="paid"`. Snapshot
fields and `cardType` are deliberately not fabricated. Dry-run by default;
writes require `--apply --confirm-target=test`, explicit verified backup
paths for both collections plus the Phase 1 rollback manifest, and a fresh
`--rollback-out` path that the script writes **before** any document update.
Preflight aborts on drift, conflicts, unknown statuses, duplicate tranIds,
missing/multiple linked payments, or amount mismatches; partial failures roll
back via guarded inverse updates (no MongoDB transactions are used or
claimed). A second run plans zero writes.

```bash
# Dry-run only (read-only):
npm run migrate:legacy-orders-payments -- --manifest <private>\rollback-manifest.json --orders-backup <private>\orders.json --payments-backup <private>\payments.json

# Apply (only after explicit approval and verified backups):
npm run migrate:legacy-orders-payments -- --apply --confirm-target=test --manifest <private>\rollback-manifest.json --orders-backup <private>\orders.json --payments-backup <private>\payments.json --rollback-out <private>\orders-payments-rollback.json
```

## Smoke checks after deploying

- `GET https://<api>/api/health` and `/api/health/ready`.
- `GET https://<api>/api/batches` returns seeded/public data.
- Sign up / sign in from the frontend, then load `/dashboard/user`.
- Admin: run `npm run admin:bootstrap -- <email>` locally against Atlas (see README).
- Cron: check the Vercel project's Cron logs; the endpoint returns 200 with a
  summary when authorized.
