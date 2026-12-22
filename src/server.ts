import type { Server } from "node:http";
import { pathToFileURL } from "node:url";

import { app } from "./app.js";
import { initializeAuth } from "./config/auth.js";
import { connectDatabase, type MongoClientFactory } from "./config/db.js";
import { env } from "./config/env.js";

export interface StartServerOptions {
  mongodbUri?: string;
  createMongoClient?: MongoClientFactory;
  port?: number;
}

/**
 * Starts the API only after MongoDB connects successfully.
 * Rejects (without listening) when the URI is missing or connecting fails.
 */
export async function startServer(options: StartServerOptions = {}): Promise<Server> {
  await connectDatabase({
    mongodbUri: options.mongodbUri,
    createMongoClient: options.createMongoClient,
  });
  initializeAuth();

  const port = options.port ?? env.port;

  return new Promise<Server>((resolve, reject) => {
    const server = app.listen(port, () => {
      console.log(
        `KrishiHaat API listening on http://localhost:${port} (${env.nodeEnv})`,
      );
      resolve(server);
    });

    // Explicit, generous Node/socket timeouts (do not terminate normal AI/upload/payment flows).
    // requestTimeout is the full request lifetime; keep it above AI upstream timeout (30s).
    // Limitation: Node-level timeouts may terminate the socket without a JSON 504 response.
    // We intentionally do NOT send a custom response timer that races ahead of handlers,
    // because that can return 504 while mutations (e.g. order/payment initiation) still commit.
    server.requestTimeout = 120_000;
    server.headersTimeout = 125_000;
    server.keepAliveTimeout = 70_000;

    server.once("error", reject);
  });
}

const entryPoint = process.argv[1] ? pathToFileURL(process.argv[1]).href : undefined;

if (entryPoint === import.meta.url) {
  startServer().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : "Unknown error";
    console.error(`Failed to start server: ${message}`);
    process.exit(1);
  });
}
