import assert from "node:assert/strict";
import { test } from "node:test";

import mongoose from "mongoose";

import { connectDatabase, type MongoClientFactory } from "../src/config/db.js";
import { startServer } from "../src/server.js";

const FAKE_URI = "mongodb://127.0.0.1:27017/krishihaat-test";
const originalConnect = mongoose.connect;

function stubConnect(implementation: () => Promise<unknown>): void {
  mongoose.connect = (async () => {
    await implementation();
    return mongoose;
  }) as unknown as typeof mongoose.connect;
}

/** Fake official-driver client factory so tests never touch a real MongoDB. */
function createFakeMongoClientFactory(): MongoClientFactory {
  return (() => ({
    connect: async () => ({}),
    db: () => ({}),
    close: async () => undefined,
  })) as unknown as MongoClientFactory;
}

function restoreConnect(): void {
  mongoose.connect = originalConnect;
}

test("connectDatabase rejects clearly when MONGODB_URI is missing", async () => {
  await assert.rejects(connectDatabase({ mongodbUri: "" }), /MONGODB_URI is not configured/);
});

test("connectDatabase reports a generic failure without leaking the URI", async () => {
  stubConnect(async () => {
    throw new Error(`driver exploded for ${FAKE_URI} with password=hunter2`);
  });

  try {
    await assert.rejects(
      connectDatabase({ mongodbUri: FAKE_URI, createMongoClient: createFakeMongoClientFactory() }),
      (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(error.message, "Failed to connect to MongoDB");
      assert.ok(!error.message.includes("hunter2"));
      assert.ok(!error.message.includes(FAKE_URI));
      return true;
    });
  } finally {
    restoreConnect();
  }
});

test("startServer rejects when MONGODB_URI is missing (no traffic accepted)", async () => {
  await assert.rejects(startServer({ mongodbUri: "" }), /MONGODB_URI is not configured/);
});

test("startServer rejects when the MongoDB connection fails (no traffic accepted)", async () => {
  stubConnect(async () => {
    throw new Error("connection refused");
  });

  try {
    await assert.rejects(
      startServer({ mongodbUri: FAKE_URI }),
      /Failed to connect to MongoDB/,
    );
  } finally {
    restoreConnect();
  }
});

test("concurrent connectDatabase calls share a single connection attempt", async () => {
  let attempts = 0;
  stubConnect(async () => {
    attempts += 1;
    await new Promise((resolve) => setTimeout(resolve, 20));
  });

  try {
    const fakeFactory = createFakeMongoClientFactory();
    const [first, second] = await Promise.all([
      connectDatabase({ mongodbUri: FAKE_URI, createMongoClient: fakeFactory }),
      connectDatabase({ mongodbUri: FAKE_URI, createMongoClient: fakeFactory }),
    ]);

    assert.equal(first, true);
    assert.equal(second, true);
    assert.equal(attempts, 1);
  } finally {
    // Clear the cached successful attempt for any later tests.
    mongoose.connection.emit("disconnected");
    restoreConnect();
  }
});
