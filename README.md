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
| `PORT` | No | `5000` | Port the API listens on |
| `NODE_ENV` | No | `development` | `development` \| `test` \| `production` |
| `CLIENT_URL` | No | `http://localhost:3000` | Public URL of the web client, used for CORS |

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

## Scripts

| Command | Description |
|---|---|
| `npm run dev` | Development server with watching (`tsx watch`) |
| `npm run build` | Compile TypeScript to `dist/` |
| `npm run start` | Run the production build |
| `npm run lint` | Run ESLint |
| `npm run typecheck` | TypeScript type check (source + tests) |
| `npm test` | Run automated tests (Node test runner; MongoDB mocked — no Atlas credentials required) |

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
