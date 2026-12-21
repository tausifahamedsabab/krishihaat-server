import mongoose from "mongoose";

import { env } from "./env";

/**
 * Connects Mongoose to MongoDB when MONGODB_URI is configured.
 * Returns false (without throwing) when no URI is set, so Phase 1
 * endpoints such as /api/health work without database credentials.
 */
export async function connectDatabase(): Promise<boolean> {
  if (!env.mongodbUri) {
    console.warn(
      "MONGODB_URI is not set; skipping database connection. " +
        "Endpoints that require the database will be unavailable.",
    );
    return false;
  }

  await mongoose.connect(env.mongodbUri);
  console.log(`MongoDB connected: ${mongoose.connection.host}`);
  return true;
}
