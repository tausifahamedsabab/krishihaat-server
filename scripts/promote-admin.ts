import { pathToFileURL } from "node:url";

import { connectDatabase } from "../src/config/db.js";
import { env } from "../src/config/env.js";
import { bootstrapFirstAdminByEmail } from "../src/modules/users/user.service.js";

/**
 * Trusted one-time first-admin bootstrap.
 *
 * Usage (locally, with your git-ignored .env configured):
 *   npm run admin:bootstrap -- you@example.com
 * or set ADMIN_BOOTSTRAP_EMAIL in your local environment.
 *
 * This is intentionally NOT an HTTP endpoint: only someone with server
 * shell + database access can run it. Rerunning it is idempotent and
 * only changes the target user's role to "admin".
 */
async function main(): Promise<void> {
  const email = process.argv[2] ?? process.env.ADMIN_BOOTSTRAP_EMAIL ?? "";

  if (!email) {
    console.error("Usage: npm run admin:bootstrap -- you@example.com");
    process.exit(1);
  }

  if (!env.mongodbUri) {
    console.error("MONGODB_URI is not configured. Set it in your local .env first.");
    process.exit(1);
  }

  await connectDatabase();
  const user = await bootstrapFirstAdminByEmail(email);
  console.log(`Promoted ${user.email} to admin (user id ${user.id}).`);
  process.exit(0);
}

const entryPoint = process.argv[1] ? pathToFileURL(process.argv[1]).href : undefined;

if (entryPoint === import.meta.url) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : "Unknown error";
    console.error(`Admin bootstrap failed: ${message}`);
    process.exit(1);
  });
}
