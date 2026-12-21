import assert from "node:assert/strict";
import { test } from "node:test";

import express from "express";

import { app } from "../src/app.js";
import { createHealthRouter } from "../src/modules/health/health.routes.js";

interface HealthBody {
  success: boolean;
  message: string;
  timestamp: string;
}

async function withServer(
  expressApp: express.Express,
  run: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const server = expressApp.listen(0);
  try {
    const address = server.address();
    assert.ok(address !== null && typeof address === "object");
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => {
      server.close((error?: Error) => (error ? reject(error) : resolve()));
    });
  }
}

function createTestApp(databaseConnected: boolean): express.Express {
  const testApp = express();
  testApp.use("/api/health", createHealthRouter(() => databaseConnected));
  return testApp;
}

test("GET /api/health returns 200 while the process is running", async () => {
  await withServer(createTestApp(false), async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/health`);
    const body = (await response.json()) as HealthBody;

    assert.equal(response.status, 200);
    assert.equal(body.success, true);
    assert.equal(body.message, "KrishiHaat API is running");
    assert.ok(!Number.isNaN(Date.parse(body.timestamp)));
  });
});

test("GET /api/health/ready returns 200 when MongoDB is connected", async () => {
  await withServer(createTestApp(true), async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/health/ready`);
    const body = (await response.json()) as HealthBody;

    assert.equal(response.status, 200);
    assert.equal(body.success, true);
    assert.equal(body.message, "Database connection is ready");
  });
});

test("GET /api/health/ready returns 503 without sensitive details when disconnected", async () => {
  await withServer(createTestApp(false), async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/health/ready`);
    const rawBody = await response.text();

    assert.equal(response.status, 503);
    const body = JSON.parse(rawBody) as HealthBody;
    assert.equal(body.success, false);
    assert.equal(body.message, "Database is not ready");
    assert.ok(!/mongodb(\+srv)?:\/\//i.test(rawBody), "response must not contain a connection URI");
    assert.ok(!/\n\s+at\s/.test(rawBody), "response must not contain a stack trace");
  });
});

test("the real app reports readiness 503 before any database connection", async () => {
  await withServer(app, async (baseUrl) => {
    const healthResponse = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthResponse.status, 200);

    const readyResponse = await fetch(`${baseUrl}/api/health/ready`);
    assert.equal(readyResponse.status, 503);
  });
});
