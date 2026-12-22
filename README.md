# KrishiHaat Server

Farm-to-Home Harvest Pre-Order Platform — API server.

## Stack

- Node.js (>= 20.19) + Express + TypeScript (strict)
- MongoDB via Mongoose 9 (connection foundation; no application collections yet)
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
| `PORT` | No | `5000` | Port the API listens on |
| `NODE_ENV` | No | `development` | `development` \| `test` \| `production` |
| `CLIENT_URL` | No | `http://localhost:3000` | Public URL of the web client, used for CORS and Better Auth trusted origins |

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
`PATCH /api/users/admin/:id/verify-operator` and
`PATCH /api/users/admin/:id/role` (admin token required).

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
