import type { Server } from "node:http";
import { pathToFileURL } from "node:url";

import { app } from "./app.js";
import { initializeAuth } from "./config/auth.js";
import { connectDatabase, disconnectDatabase, type MongoClientFactory } from "./config/db.js";
import { env } from "./config/env.js";
import { startPreorderExpiryJob } from "./modules/orders/preorder-expiry.job.js";

export interface StartServerOptions {
  mongodbUri?: string;
  createMongoClient?: MongoClientFactory;
  port?: number;
}

export interface GracefulShutdownOptions {
  timeoutMs?: number;
  disconnect?: () => Promise<void>;
  exit?: (code: number) => void;
  onSignal?: (signal: NodeJS.Signals, handler: () => void) => void;
  offSignal?: (signal: NodeJS.Signals, handler: () => void) => void;
  logger?: Pick<Console, "log" | "warn" | "error">;
}

export interface GracefulShutdownHandle {
  shutdown: (signal?: string) => Promise<void>;
  isShuttingDown: () => boolean;
}

const DEFAULT_SHUTDOWN_TIMEOUT_MS = 10_000;

function closeHttpServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    // If not listening, treat as already closed.
    const address = server.address();
    const listening = (server as unknown as { listening?: boolean }).listening;
    if (address === null && listening === false) {
      resolve();
      return;
    }

    server.close((error?: Error) => {
      if (error) {
        reject(error);
        return;
      }
      resolve();
    });
  });
}

export function registerGracefulShutdown(
  server: Server,
  options: GracefulShutdownOptions = {},
): GracefulShutdownHandle {
  const timeoutMs = options.timeoutMs ?? DEFAULT_SHUTDOWN_TIMEOUT_MS;
  const disconnect = options.disconnect ?? disconnectDatabase;
  const exit = options.exit ?? ((code: number) => { process.exit(code); });
  const onSignal = options.onSignal ?? ((signal, handler) => { process.on(signal, handler); });
  const offSignal = options.offSignal ?? ((signal, handler) => { process.off(signal, handler); });
  const logger = options.logger ?? console;

  let shuttingDown = false;
  let shutdownPromise: Promise<void> | null = null;

  const shutdown = async (signal = "shutdown"): Promise<void> => {
    if (shutdownPromise) return shutdownPromise;

    shuttingDown = true;
    shutdownPromise = (async () => {
      logger.log(`Received ${signal}. Starting graceful shutdown...`);

      let exitCode = 0;
      let forced = false;
      let forceTimer: NodeJS.Timeout | undefined;

      try {
        const closePromise = closeHttpServer(server);
        const timeoutPromise = new Promise<"timeout">((resolve) => {
          forceTimer = setTimeout(() => resolve("timeout"), timeoutMs);
          forceTimer.unref?.();
        });

        const result = await Promise.race([closePromise.then(() => "closed" as const), timeoutPromise]);
        if (result === "timeout") {
          forced = true;
          exitCode = 1;
          logger.warn(
            `Graceful shutdown timed out after ${timeoutMs}ms. Forcing exit; in-flight requests may not have finished.`,
          );
          // Best effort: let close continue in background; do not hang process.
          void closePromise.catch((error: unknown) => {
            const message = error instanceof Error ? error.message : "Unknown error";
            logger.error(`HTTP server close error after timeout: ${message}`);
          });
        } else {
          logger.log("HTTP server closed.");
        }
      } catch (error) {
        exitCode = 1;
        const message = error instanceof Error ? error.message : "Unknown error";
        logger.error(`Error while closing HTTP server: ${message}`);
      } finally {
        if (forceTimer) clearTimeout(forceTimer);
      }

      try {
        await disconnect();
        logger.log("Database disconnected.");
      } catch (error) {
        exitCode = 1;
        const message = error instanceof Error ? error.message : "Unknown error";
        logger.error(`Error while disconnecting database: ${message}`);
      }

      if (forced) {
        logger.warn("Shutdown forced after grace period.");
      }

      exit(exitCode);
    })();

    return shutdownPromise;
  };

  const onSigterm = () => { void shutdown("SIGTERM"); };
  const onSigint = () => { void shutdown("SIGINT"); };

  onSignal("SIGTERM", onSigterm);
  onSignal("SIGINT", onSigint);

  // Ensure handlers don't pile up if caller manages lifecycle (tests).
  void offSignal;

  return {
    shutdown,
    isShuttingDown: () => shuttingDown,
  };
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
      registerGracefulShutdown(server);
      // DB-driven preorder expiry sweep; safe across restarts and instances.
      startPreorderExpiryJob();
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
