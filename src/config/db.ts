import mongoose from "mongoose";

import { env } from "./env.js";

const MISSING_MONGODB_URI_MESSAGE =
  "MONGODB_URI is not configured. Set MONGODB_URI in the server environment " +
  "(see .env.example) before starting the server.";

let connectionPromise: Promise<boolean> | null = null;

export function isDatabaseConnected(): boolean {
  return mongoose.connection.readyState === 1;
}

// Graceful handling of later disconnection: clear the cached promise so a
// future connect attempt can be made, and never surface connection details.
mongoose.connection.on("disconnected", () => {
  connectionPromise = null;
  console.warn("MongoDB disconnected");
});

mongoose.connection.on("error", (error: Error) => {
  console.error(`MongoDB connection error: ${error.name}`);
});

export interface ConnectDatabaseOptions {
  mongodbUri?: string;
}

/**
 * Connects Mongoose to MongoDB exactly once.
 *
 * - Throws a clear error when no MongoDB URI is configured.
 * - Throws a generic error when the connection fails; the underlying
 *   driver error (which may contain connection details) is kept only as
 *   `cause` and is never logged or returned to clients.
 * - Concurrent/repeated calls share a single connection attempt.
 */
export function connectDatabase(options: ConnectDatabaseOptions = {}): Promise<boolean> {
  if (isDatabaseConnected()) {
    return Promise.resolve(true);
  }

  if (connectionPromise) {
    return connectionPromise;
  }

  const mongodbUri = options.mongodbUri ?? env.mongodbUri;

  if (!mongodbUri) {
    return Promise.reject(new Error(MISSING_MONGODB_URI_MESSAGE));
  }

  connectionPromise = (async () => {
    try {
      await mongoose.connect(mongodbUri);
      console.log("MongoDB connected");
      return true;
    } catch (error) {
      connectionPromise = null;
      throw new Error("Failed to connect to MongoDB", {
        cause: error instanceof Error ? error : undefined,
      });
    }
  })();

  return connectionPromise;
}
