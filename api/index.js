import { app } from "../dist/app.js";
import { initializeAuth } from "../dist/config/auth.js";
import { connectDatabase } from "../dist/config/db.js";

/**
 * Vercel serverless entry point.
 *
 * The Express app is built from `src/` into `dist/` by the project build
 * command, and this file only adapts it to a serverless invocation: no
 * `app.listen`, no long-running process. The database connection and Better
 * Auth instance are initialized lazily once per warm instance and reused by
 * later invocations (both initializers are idempotent); a failed
 * initialization is not cached, so the next request retries.
 */
let ready = null;

async function ensureReady() {
  if (!ready) {
    ready = (async () => {
      await connectDatabase();
      initializeAuth();
    })().catch((error) => {
      ready = null;
      throw error;
    });
  }
  return ready;
}

export default async function handler(req, res) {
  await ensureReady();
  app(req, res);
}
