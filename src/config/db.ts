import mongoose from "mongoose";
import { MongoClient, type Db } from "mongodb";

import { env } from "./env.js";

const MISSING_MONGODB_URI_MESSAGE =
  "MONGODB_URI is not configured. Set MONGODB_URI in the server environment " +
  "(see .env.example) before starting the server.";

let connectionPromise: Promise<boolean> | null = null;
let mongoClient: MongoClient | null = null;
let adapterDb: Db | null = null;

export type MongoClientFactory = (uri: string) => Pick<MongoClient, "connect" | "db" | "close">;

/**
 * Returns the official-driver database handle shared with the Better Auth
 * MongoDB adapter. Throws (without sensitive details) before connection.
 */
export function getAdapterDb(): Db {
  if (!adapterDb) {
    throw new Error(
      "MongoDB adapter database is not connected. Start the server so the database connection is established first.",
    );
  }
  return adapterDb;
}

export function getMongoClient(): MongoClient {
  if (!mongoClient) {
    throw new Error(
      "MongoDB client is not connected. Start the server so the database connection is established first.",
    );
  }
  return mongoClient;
}

export function isDatabaseConnected(): boolean {
  return mongoose.connection.readyState === 1;
}

// Graceful handling of later disconnection: clear the cached promise so a
// future connect attempt can be made, and never surface connection details.
mongoose.connection.on("disconnected", () => {
  connectionPromise = null;
  console.warn("MongoDB disconnected");
});

export interface ConnectDatabaseOptions {
  mongodbUri?: string;
  createMongoClient?: MongoClientFactory;
}

mongoose.connection.on("error", (error: Error) => {
  console.error(`MongoDB connection error: ${error.name}`);
});

/**
 * Disconnects Mongoose and the official MongoDB driver client (used by the
 * Better Auth adapter). Safe to call when not connected.
 */
export async function disconnectDatabase(): Promise<void> {
  const client = mongoClient;
  mongoClient = null;
  adapterDb = null;
  connectionPromise = null;

  const errors: unknown[] = [];

  try {
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
  } catch (error) {
    errors.push(error);
  }

  try {
    if (client) {
      await client.close();
    }
  } catch (error) {
    errors.push(error);
  }

  if (errors.length > 0) {
    throw new Error("Failed to disconnect database cleanly");
  }
}

/**
 * Connects Mongoose and the official MongoDB driver client (used by the
 * Better Auth adapter) to the same database exactly once.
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

  const createMongoClient: MongoClientFactory =
    options.createMongoClient ?? ((uri: string) => new MongoClient(uri));

  connectionPromise = (async () => {
    try {
      await mongoose.connect(mongodbUri);

      const client = createMongoClient(mongodbUri);
      await client.connect();
      mongoClient = client as MongoClient;
      adapterDb = client.db();

      console.log("MongoDB connected");
      return true;
    } catch (error) {
      connectionPromise = null;
      mongoClient = null;
      adapterDb = null;
      throw new Error("Failed to connect to MongoDB", {
        cause: error instanceof Error ? error : undefined,
      });
    }
  })();

  return connectionPromise;
}
