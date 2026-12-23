# KrishiHaat Server

Farm-to-Home Harvest Pre-Order Platform — API server (Express + TypeScript + MongoDB).

KrishiHaat connects verified Bangladeshi farmer groups with city buyers: operators publish harvest batches, buyers pre-order by the kilogram and pay through SSLCommerz, admins manage crops, verify operators and watch analytics.

- **Live API:** `https://krishihaat-server-xi.vercel.app` *(intended production API)*
- **Frontend:** `https://krishihaat.vercel.app` *(placeholder — replace with the deployed client URL)*
- **Repositories:** [server](https://github.com/tausifahamedsabab/krishihaat-server) · [client](https://github.com/tausifahamedsabab/krishihaat-client)

## Demo accounts

Created by `npm run seed` (password for all: `Demo1234`).

| Role | Email |
|---|---|
| Admin | `admin@krishihaat.demo` |
| Operator (verified) | `operator1@krishihaat.demo` |
| Operator (unverified) | `operator-pending@krishihaat.demo` |
| User (buyer) | `buyer@krishihaat.demo` |

## AI feature

**KrishiHaat AI Assistant** — a Gemini-powered assistant in `src/modules/ai` that answers buyer/operator questions about harvests using live open-batch data from MongoDB, with a KrishiHaat system instruction that forbids invented listings. The Gemini key is server-only; the client calls `POST /api/ai/chat`.

## Stack

- Node.js (>= 20.19) + Express + TypeScript (strict)
- MongoDB via Mongoose 9 (users, crops, batches, orders and payments models)
- ESLint (TypeScript)
- Modular feature-based architecture under `src/modules/`
- Automated tests with the built-in Node.js test runner (database mocked; no Atlas credentials needed)

## Prerequisites

- Node.js >= 20.19
- npm
- A MongoDB connection string to **run** the server (automated tests do not need one)

## Environment variables

Variables live in a local, git-ignored `.env` file and are validated in
`src/config/env.ts`. Copy the template and fill in your own values:

```bash
cp .env.example .env          # macOS/Linux
copy .env.example .env        # Windows cmd
```

| Variable | Required | Default | Description |
|---|---|---|---|
| `MONGODB_URI` | **Yes — server refuses to start without it** | — | MongoDB connection string, e.g. `mongodb+srv://<username>:<password>@<cluster-host>/<database>?retryWrites=true&w=majority` |
| `BETTER_AUTH_SECRET` | **Yes — server refuses to start without it** | — | Long random secret (generate locally; also encrypts JWT signing keys) |
| `BETTER_AUTH_URL` | **Yes — server refuses to start without it** | — | Public base URL of this API, e.g. `http://localhost:5000` |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | No (both needed for Google sign-in) | — | Google OAuth Web client credentials |
| `SSLCOMMERZ_STORE_ID` / `SSLCOMMERZ_STORE_PASSWORD` | No (payments return 503 until set) | — | SSLCommerz sandbox store credentials (server only) |
| `SSLCOMMERZ_IS_LIVE` | No | `false` | `true` only with live credentials + explicit approval |
| `SERVER_URL` | No (required for payments) | — | Public HTTPS base URL of this API (callbacks + IPN). The old `SERVER_PUBLIC_URL` name is still read as a fallback |
| `GEMINI_API_KEY` / `GEMINI_MODEL` | No (AI returns 503 until set) | `gemini-3.5-flash-lite` | Gemini API key (server only) + model name |
| `IMGBB_API_KEY` | No (uploads return 503 until set) | — | ImgBB API key (server only) |
| `PORT` | No | `5000` | Port the API listens on |
| `NODE_ENV` | No | `development` | `development` \| `test` \| `production` |
| `CLIENT_URL` | No | `http://localhost:3000` | Public URL of the web client, used for CORS and Better Auth trusted origins |
| `AUTH_COOKIE_SAME_SITE` | No | `lax` | `lax` \| `none` \| `strict`; use `none` (https) for cross-site deployments |
| `CRON_SECRET` | No | — | Bearer secret Vercel Cron sends to `/api/cron/preorder-expiry` (endpoint returns 503 without it) |
| `MAINTENANCE_MODE` | No | `false` | When `true`, public API routes return 503 (health stays up; admins can bypass) |
| `ENABLE_STOCK_OUT_PREORDER` | No | `false` | Extra feature: stock-out preorder queue; off keeps the PDF "Sold Out" behavior |
| `ALLOW_PROD_SEED` | No | — | Only for `npm run seed`; refuses production unless set to `true` locally |

Vercel Cron calls `/api/cron/preorder-expiry` once a day (Hobby plan limit, see
`vercel.json`). The expiry sweep only releases expired stock-out preorder
allocations, so it is an extra feature and never required for a PDF flow.

Security notes:

- `.env` is git-ignored — never commit it.
- Never paste your connection string into chat, tickets, or logs. The server
  never logs `MONGODB_URI` or includes it in API responses.

## Getting started

```bash
npm install
npm run dev
```

Startup is deterministic: the server connects to MongoDB **first** and only
then starts accepting API traffic.

- Missing `MONGODB_URI` → startup fails immediately with a clear error.
- Connection failure → startup fails and the process exits non-zero.
- On success you will see `MongoDB connected` followed by the listening log.

## Health and readiness endpoints

| Endpoint | Behaviour |
|---|---|
| `GET /api/health` | HTTP 200 while the API process is running: `{ "success": true, "message": "KrishiHaat API is running", "timestamp": "..." }` |
| `GET /api/health/ready` | HTTP **200** only when MongoDB is connected (`"Database connection is ready"`); HTTP **503** when disconnected (`"Database is not ready"`) |

Readiness responses never expose connection strings, credentials, or stack traces.

## Authentication (Better Auth + JWT)

- Better Auth is mounted at `/api/auth/*` (before `express.json()`), using the
  official MongoDB adapter against the same database as Mongoose. Better Auth
  owns the `users` collection (`user.modelName: "users"`) plus its internal
  `session` / `account` / `verification` / `jwks` collections. There is no
  second user collection; Mongoose models map onto `users`.
- Additional user fields: `phone`, `district`, `address`, `farmName` (user
  input) and server-owned `role` (`user` default) / `isVerified` (`false`
  default) with `input: false` — they cannot be set from signup payloads,
  profile updates, or OAuth profiles. Passwords need ≥6 chars with upper and
  lower case.
- The JWT plugin (`/api/auth/token`, `/api/auth/jwks`) issues 15-minute
  EdDSA JWTs with a minimal payload. Express `verifyToken` verifies them
  with `jose` against the remote JWKS (issuer/audience = `BETTER_AUTH_URL`),
  then loads the current user/role from MongoDB by `sub`. Role guards:
  `verifyUser`, `verifyOperator` (role operator **and** verified),
  `verifyAdmin`. Missing/invalid token → 401; insufficient permission → 403.
- Google sign-in is enabled only when both `GOOGLE_CLIENT_ID` and
  `GOOGLE_CLIENT_SECRET` are set. In Google Cloud Console, add the redirect
  URI `<BETTER_AUTH_URL>/api/auth/callback/google` and the client origin
  (`CLIENT_URL`) as an authorized JavaScript origin.

### First admin (trusted bootstrap, no public endpoint)

There is deliberately no API to create the first admin. After registering
your own account normally, promote it from a trusted local shell:

```bash
npm run admin:bootstrap -- you@example.com
```

This requires your local `.env` (`MONGODB_URI`) and is idempotent. Afterwards
admins can verify operators / change roles via
`PATCH /api/admin/users/:id/verify` and
`PATCH /api/users/admin/:id/role` (admin token required).

## Notifications (derived feed — no extra collection)

`GET /api/notifications/my` (JWT required) returns the caller's latest
notifications derived on read from orders/payments/batches/users — there
is deliberately no `notifications` collection (see `DECISIONS.md`).
Query: `?limit=20&category=order|payment|operator|batch|admin&unread=true`.
Response `data` contains `notifications` (`id, type, category, title,
message, createdAt, isRead, actionUrl`) and `summary {total, unread, read}`
(computed over the full derived feed before filters). Roles see only
their scoped events: buyers their orders/payments, operators their
batches' orders/payments/status changes, admins pending operator
applications and refund-pending/failed payments. `POST
/api/notifications/read` stamps the caller's `notificationsLastReadAt`
(server-owned; never settable via profile/Better Auth fields) and returns
the updated unread count. Historical approval/rejection timing cannot be
reconstructed from stored records and is therefore not fabricated.

## External integrations (manual setup — never paste secrets in chat)

- **MongoDB Atlas:** create a cluster, a database user, and allow your IP in
  Network Access. Put the SRV URI (with database name, e.g. `/krishihaat`)
  in your local `.env` only.
- **SSLCommerz (sandbox):** obtain sandbox store ID/password from
  SSLCommerz, set `SSLCOMMERZ_*` + `SERVER_URL` to a public HTTPS URL
  reachable by the gateway (IPN cannot reach `localhost` — use your deployed
  staging URL or a tunnel for local callback tests). Payment flow:
  `POST /api/payments/initiate` (buyer token) → gateway → callbacks at
  `/api/payments/callback/{success,fail,cancel,ipn}` → server-to-server
  validation → atomic stock decrement. `refund_pending` payments are
  preserved for manual refund handling; this codebase does not execute
  automatic gateway refunds.
- **Gemini:** create a key in Google AI Studio, set `GEMINI_API_KEY`
  (+ optional `GEMINI_MODEL`). The assistant answers only from live open
  batches fetched server-side. Without a key the endpoint returns 503.
- **ImgBB:** set `IMGBB_API_KEY`; batch/crop images are uploaded through
  `POST /api/uploads/image` (verified operator/admin only) and stored as
  URLs — never base64 in MongoDB.

## Seed data (development only)

```bash
npm run seed
```

Creates demo crops (9), two verified operators + a buyer (password
`Demo1234`, see `scripts/seed-data.ts`), 11 batches across
Open/sold-out/Dispatched/Delivered/Cancelled, and paid orders with
validated payment records — all scoped to the demo accounts/titles, safe
to rerun, and refused in production unless `ALLOW_PROD_SEED=true`.

## API summary

| Area | Endpoints |
|---|---|
| Health | `GET /api/health`, `GET /api/health/ready` |
| Auth (Better Auth) | `/api/auth/*` (sign-up/in/out, `token`, `jwks`, Google callback) |
| Users | `GET/PATCH /api/users/me`, `GET /api/users/me/stats`, admin list/detail/role/verify |
| Crops | `GET /api/crops` (public active), admin CRUD under `/api/crops` + `/manage` |
| Batches | public `GET /api/batches[/:id]`, operator `POST/PATCH/DELETE /api/batches[/mine…]`, admin `/api/batches/admin/*` |
| Orders | `POST/GET /api/orders`, `GET /api/orders/:id` (buyer, own only) |
| Payments | `POST /api/payments/initiate`, callbacks, buyer list/detail, admin `/api/payments/admin/*` |
| AI | `POST /api/ai/chat` (authenticated buyer) |
| Uploads | `POST /api/uploads/image` (verified operator/admin) |
| Admin stats | `GET /api/admin/stats` |

## Deployment

Client → Vercel (root directory `client/`). Server → Vercel as a separate
serverless project (`api/index.js` + `vercel.json`, no `app.listen`) or any
Node ≥20.19 host running `npm run build` + `npm start`. Background expiry runs
through a Vercel Schedule endpoint protected by `CRON_SECRET`, never
`setInterval`. See `DEPLOYMENT.md` for both Vercel projects, environment
variable names, MongoDB Atlas, Google OAuth and SSLCommerz steps. Production
cookies work best when the client and API share a registrable domain
(e.g. `app.` + `api.` subdomains, same-site); cross-site deployments need
`AUTH_COOKIE_SAME_SITE=none` (https) review. Nothing is deployed or switched
to SSLCommerz live mode without explicit approval.

## Scripts

| Command | Description |
|---|---|
| `npm run dev` | Development server with watching (`tsx watch`) |
| `npm run build` | Compile TypeScript to `dist/` |
| `npm run start` | Run the production build |
| `npm run lint` | Run ESLint |
| `npm run typecheck` | TypeScript type check (source + tests) |
| `npm test` | Run automated tests (Node test runner; MongoDB mocked — no Atlas credentials required) |
| `npm run admin:bootstrap -- <email>` | Trusted one-time first-admin promotion (see Authentication) |
| `npm run seed` | Seed development demo data (see Seed data) |

## Project structure

```
src/
  server.ts                     Entry point: connects DB, then listens (main guard)
  app.ts                        Express app: CORS, JSON, routes, error handling
  config/
    env.ts                      Environment parsing/validation (+ local .env loading)
    db.ts                       Mongoose connection: single shared attempt,
                                clear failures, disconnect handling, readiness check
  common/
    middleware/                 Shared middleware (404/error handlers)
  modules/
    health/                     GET /api/health · GET /api/health/ready
    users/ crops/ batches/      Feature modules (implemented in later phases)
    orders/ payments/ ai/ uploads/
tests/
  health.test.ts                Health/readiness endpoint tests (mocked DB state)
  db.test.ts                    Connection/startup failure tests (mocked driver)
```
