import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import express from "express";
import mongoose from "mongoose";

import { HttpError } from "../src/common/http-error.js";
import { errorHandler, notFoundHandler } from "../src/common/middleware/error-handler.js";
import { maintenanceMode, isMaintenanceModeEnabled } from "../src/common/middleware/maintenance.js";
import { askAssistant, resetAiRateLimit } from "../src/modules/ai/ai.service.js";

interface JsonBody {
  success: boolean;
  message: string;
  code?: string;
  retryAfterSeconds?: number;
}

async function withServer(
  app: express.Express,
  run: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const server = app.listen(0);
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

function makeApp(): express.Express {
  const app = express();
  app.use("/api", maintenanceMode);
  app.use(express.json({ limit: "1kb" }));
  app.get("/api/boom", () => {
    throw new Error("secret boom");
  });
  app.get("/api/http", () => {
    throw new HttpError(418, "teapot");
  });
  app.post("/api/echo", (req, res) => {
    res.json({ success: true, body: req.body });
  });
  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}

afterEach(() => {
  delete process.env.MAINTENANCE_MODE;
  resetAiRateLimit();
});

test("unknown API route returns generic 404 without path leak", async () => {
  await withServer(makeApp(), async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/does-not-exist?token=secret`);
    const raw = await res.text();
    const body = JSON.parse(raw) as JsonBody;
    assert.equal(res.status, 404);
    assert.equal(body.success, false);
    assert.equal(body.message, "The requested resource was not found.");
    assert.equal(body.code, "NOT_FOUND");
    assert.ok(!raw.includes("/api/does-not-exist"));
    assert.ok(!raw.includes("secret"));
  });
});

test("malformed JSON returns 400 INVALID_JSON", async () => {
  await withServer(makeApp(), async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/echo`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{bad json",
    });
    const body = (await res.json()) as JsonBody;
    assert.equal(res.status, 400);
    assert.equal(body.code, "INVALID_JSON");
    assert.match(body.message, /invalid json/i);
  });
});

test("oversized JSON body returns 413", async () => {
  await withServer(makeApp(), async (baseUrl) => {
    const big = "x".repeat(2000);
    const res = await fetch(`${baseUrl}/api/echo`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ big }),
    });
    const body = (await res.json()) as JsonBody;
    assert.equal(res.status, 413);
    assert.equal(body.code, "PAYLOAD_TOO_LARGE");
  });
});

test("HttpError preserves status and message", async () => {
  await withServer(makeApp(), async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/http`);
    const body = (await res.json()) as JsonBody;
    assert.equal(res.status, 418);
    assert.equal(body.message, "teapot");
  });
});

test("unknown error returns safe 500 with no stack leak", async () => {
  await withServer(makeApp(), async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/boom`);
    const raw = await res.text();
    const body = JSON.parse(raw) as JsonBody;
    assert.equal(res.status, 500);
    assert.equal(body.message, "Internal server error");
    assert.equal(body.code, "INTERNAL_ERROR");
    assert.ok(!raw.includes("secret boom"));
    assert.ok(!raw.includes("\\n    at"));
  });
});

test("error handler maps mongoose cast/validation/duplicate/db-unavailable", async () => {
  const app = express();
  app.get("/cast", () => { throw new mongoose.Error.CastError("ObjectId", "bad", "_id"); });
  app.get("/dup", () => { const e = Object.assign(new Error("dup"), { code: 11000 }); throw e; });
  app.get("/dbdown", () => { const e = new Error("buffering timed out"); e.name = "MongooseServerSelectionError"; throw e; });
  app.get("/validation", () => {
    const err = new mongoose.Error.ValidationError();
    err.addError("name", new mongoose.Error.ValidatorError({ message: "Name is required.", path: "name" }));
    throw err;
  });
  app.use(errorHandler);

  await withServer(app, async (baseUrl) => {
    const cast = await (await fetch(`${baseUrl}/cast`)).json() as JsonBody;
    assert.equal(cast.code, "INVALID_ID");
    const dup = await (await fetch(`${baseUrl}/dup`)).json() as JsonBody;
    assert.equal(dup.code, "DUPLICATE_KEY");
    const db = await (await fetch(`${baseUrl}/dbdown`)).json() as JsonBody;
    assert.equal(db.code, "SERVICE_UNAVAILABLE");
    const val = await (await fetch(`${baseUrl}/validation`)).json() as JsonBody;
    assert.equal(val.code, "VALIDATION_ERROR");
    assert.match(val.message, /Name is required/);
  });
});

test("maintenance mode blocks API but keeps /api/health accessible", async () => {
  process.env.MAINTENANCE_MODE = "true";
  assert.equal(isMaintenanceModeEnabled(), true);
  const app = express();
  app.use("/api", maintenanceMode);
  app.use(express.json());
  app.get("/api/health", (_req, res) => { res.json({ success: true, message: "ok" }); });
  app.post("/api/echo", (req, res) => { res.json({ success: true, body: req.body }); });
  app.use(notFoundHandler);
  app.use(errorHandler);

  await withServer(app, async (baseUrl) => {
    const health = await fetch(`${baseUrl}/api/health`);
    assert.equal(health.status, 200);

    const blocked = await fetch(`${baseUrl}/api/echo`, { method: "POST", headers: {"content-type":"application/json"}, body: "{}" });
    const body = (await blocked.json()) as JsonBody;
    assert.equal(blocked.status, 503);
    assert.equal(body.code, "MAINTENANCE_MODE");
    assert.match(body.message, /maintenance/i);
  });
});

test("AI rate limit throws 429 with retryAfterSeconds", async () => {
  resetAiRateLimit();
  const opts = {
    apiKey: "test-key",
    model: "test-model",
    now: 1000,
    contextBatches: [],
    fetchImpl: async () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "ok" }] } }] }), { status: 200 }),
  };
  for (let i = 0; i < 20; i++) {
    await askAssistant("user-1", { message: "hi", history: [] }, opts);
  }
  await assert.rejects(
    () => askAssistant("user-1", { message: "hi", history: [] }, opts),
    (err: unknown) => {
      assert.ok(err instanceof HttpError);
      assert.equal(err.status, 429);
      assert.equal(err.code, "RATE_LIMITED");
      assert.ok((err.retryAfterSeconds ?? 0) > 0);
      return true;
    },
  );
});

test("Gemini 429 maps to safe 429 and Gemini timeout maps to 503", async () => {
  resetAiRateLimit();
  await assert.rejects(
    () => askAssistant("u2", { message: "hi", history: [] }, {
      apiKey: "k",
      model: "m",
      now: 1,
      contextBatches: [],
      fetchImpl: async () => new Response(JSON.stringify({ error: { status: "RESOURCE_EXHAUSTED", message: "quota" } }), { status: 429, headers: { "retry-after": "7" } }),
    }),
    (err: unknown) => err instanceof HttpError && err.status === 429 && err.code === "AI_RATE_LIMITED" && err.retryAfterSeconds === 7,
  );

  resetAiRateLimit();
  await assert.rejects(
    () => askAssistant("u3", { message: "hi", history: [] }, {
      apiKey: "k",
      model: "m",
      now: 2,
      contextBatches: [],
      fetchImpl: async () => { const e = new Error("timeout"); e.name = "TimeoutError"; throw e; },
    }),
    (err: unknown) => err instanceof HttpError && err.status === 503 && err.code === "AI_TIMEOUT",
  );
});
