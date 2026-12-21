# KrishiHaat Server

Farm-to-Home Harvest Pre-Order Platform — API server.

## Stack

- Node.js + Express + TypeScript (strict)
- MongoDB via Mongoose (connection ready; no collections are created in Phase 1)
- ESLint (TypeScript)
- Modular feature-based architecture under `src/modules/`

## Prerequisites

- Node.js >= 20
- npm
- MongoDB is **not** required to run the Phase 1 health check

## Getting started

```bash
cp .env.example .env
npm install
npm run dev
```

The server listens on http://localhost:5000 by default.

### Health check

```bash
curl http://localhost:5000/api/health
```

Returns HTTP 200:

```json
{ "success": true, "message": "KrishiHaat API is running", "timestamp": "..." }
```

This endpoint does not require MongoDB credentials. If `MONGODB_URI` is unset,
database connection is skipped with a warning.

## Environment variables

See `.env.example`. Variables are validated in `src/config/env.ts`:

| Variable | Required (Phase 1) | Default |
|---|---|---|
| `NODE_ENV` | No | `development` |
| `PORT` | No | `5000` |
| `CORS_ORIGIN` | No | `http://localhost:3000` |
| `MONGODB_URI` | No (required by later database phases) | — |

> Never commit real secrets. `.env` is git-ignored.

## Scripts

| Command | Description |
|---|---|
| `npm run dev` | Development server with watching (`tsx watch`) |
| `npm run build` | Compile TypeScript to `dist/` |
| `npm run start` | Run the production build |
| `npm run lint` | Run ESLint |
| `npm run typecheck` | TypeScript type check (`tsc --noEmit`) |

## Project structure

```
src/
  server.ts                     Entry point (starts HTTP server)
  app.ts                        Express app: CORS, JSON, routes, error handling
  config/
    env.ts                      Environment variable parsing/validation
    db.ts                       Mongoose connection setup
  common/
    middleware/                 Shared middleware (404/error handlers)
  modules/
    health/                     GET /api/health
    users/ crops/ batches/      Feature modules (implemented in later phases)
    orders/ payments/ ai/ uploads/
```
