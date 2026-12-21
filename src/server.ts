import type { Server } from "node:http";
import { pathToFileURL } from "node:url";

import { app } from "./app.js";
import { connectDatabase } from "./config/db.js";
import { env } from "./config/env.js";

export interface StartServerOptions {
  mongodbUri?: string;
  port?: number;
}

/**
 * Starts the API only after MongoDB connects successfully.
 * Rejects (without listening) when the URI is missing or connecting fails.
 */
export async function startServer(options: StartServerOptions = {}): Promise<Server> {
  await connectDatabase({ mongodbUri: options.mongodbUri });

  const port = options.port ?? env.port;

  return new Promise<Server>((resolve, reject) => {
    const server = app.listen(port, () => {
      console.log(
        `KrishiHaat API listening on http://localhost:${port} (${env.nodeEnv})`,
      );
      resolve(server);
    });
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
