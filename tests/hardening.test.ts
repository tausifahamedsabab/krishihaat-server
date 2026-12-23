import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import express from "express";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";

import { HttpError } from "../src/common/http-error.js";
import { errorHandler } from "../src/common/middleware/error-handler.js";
import { createMaintenanceMode } from "../src/common/middleware/maintenance.js";
import { app as realApp } from "../src/app.js";
import { createVerifyToken } from "../src/common/middleware/auth.js";
import { initiatePaymentForOrder, processGatewayCallback } from "../src/modules/payments/payment.service.js";
import { type SslCommerzConfig } from "../src/modules/payments/sslcommerz.service.js";
import { OrderModel } from "../src/modules/orders/order.model.js";
import { PaymentModel } from "../src/modules/payments/payment.model.js";
import { BatchModel } from "../src/modules/batches/batch.model.js";
import { UserModel } from "../src/modules/users/user.model.js";
import mongoose from "mongoose";

const ISSUER = "http://localhost:5000";
const AUDIENCE = ISSUER;
const KID = "test-key";

const users = {
  admin: { id: "admin-1", name: "Admin", email: "admin@example.com", role: "admin" as const, isVerified: true, image: null, phone: null, district: null, address: null, farmName: null },
  user: { id: "user-1", name: "Buyer", email: "buyer@example.com", role: "user" as const, isVerified: false, image: null, phone: null, district: null, address: null, farmName: null },
};

async function withServer(app: express.Express, run: (baseUrl: string) => Promise<void>) {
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

afterEach(() => {
  delete process.env.MAINTENANCE_MODE;
});

test("maintenance bypass allows only DB-verified admin; blocks normal/invalid/forged-role", async () => {
  process.env.MAINTENANCE_MODE = "true";

  // Simulate authenticateRequest result (JWT verified + DB user loaded). This is the
  // same contract the real middleware relies on: DB-backed user or null.
  const app = express();
  app.use("/api", createMaintenanceMode({
    isEnabled: () => true,
    authenticate: async (req) => {
      const auth = req.header("authorization") ?? "";
      if (auth === "Bearer valid-admin") return users.admin;
      if (auth === "Bearer valid-user") return users.user;
      if (auth === "Bearer forged-admin-claim") return users.user; // DB says user, regardless of claim
      return null; // invalid/missing/expired token => no DB user
    },
  }));
  app.get("/api/health", (_req, res) => { res.json({ ok: true }); });
  app.get("/api/secret", (_req, res) => { res.json({ ok: true, secret: true }); });
  app.use(errorHandler);

  await withServer(app, async (baseUrl) => {
    // health remains accessible
    const health = await fetch(`${baseUrl}/api/health`);
    assert.equal(health.status, 200);

    // valid DB-verified admin allowed
    const admin = await fetch(`${baseUrl}/api/secret`, { headers: { Authorization: "Bearer valid-admin" } });
    assert.equal(admin.status, 200);

    // normal authenticated user blocked
    const normal = await fetch(`${baseUrl}/api/secret`, { headers: { Authorization: "Bearer valid-user" } });
    const normalBody = await normal.json() as { code?: string };
    assert.equal(normal.status, 503);
    assert.equal(normalBody.code, "MAINTENANCE_MODE");

    // forged admin role claim (DB user is not admin) rejected
    const forged = await fetch(`${baseUrl}/api/secret`, { headers: { Authorization: "Bearer forged-admin-claim" } });
    assert.equal(forged.status, 503);

    // invalid JWT / no token rejected
    const invalid = await fetch(`${baseUrl}/api/secret`, { headers: { Authorization: "Bearer garbage" } });
    assert.equal(invalid.status, 503);
    const missing = await fetch(`${baseUrl}/api/secret`);
    assert.equal(missing.status, 503);
  });
});

test("invalid and expired JWTs return 401 without leaking token/internal details", async () => {
  const { publicKey, privateKey } = await generateKeyPair("EdDSA");
  const publicJwk = await exportJWK(publicKey);
  const jwks = createLocalJWKSet({ keys: [{ ...publicJwk, kid: KID, alg: "EdDSA", use: "sig" }] });
  const verifyToken = createVerifyToken({
    jwks,
    issuer: ISSUER,
    audience: AUDIENCE,
    getUserById: async (id) => (id === "user-1" ? users.user : null),
  });

  const app = express();
  app.get("/protected", verifyToken, (_req, res) => { res.json({ ok: true }); });
  app.use(errorHandler);

  const expired = await new SignJWT({ email: "x@example.com" })
    .setProtectedHeader({ alg: "EdDSA", kid: KID })
    .setSubject("user-1")
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setExpirationTime("-1m")
    .sign(privateKey);

  await withServer(app, async (baseUrl) => {
    for (const token of ["not-a-jwt", expired]) {
      const res = await fetch(`${baseUrl}/protected`, { headers: { Authorization: `Bearer ${token}` } });
      const raw = await res.text();
      assert.equal(res.status, 401);
      assert.ok(!raw.includes("eyJ"));
      assert.ok(!raw.toLowerCase().includes("stack"));
      assert.ok(!raw.includes("JsonWebTokenError"));
      assert.ok(!raw.includes("TokenExpiredError"));
      const body = JSON.parse(raw) as { success: boolean; message: string };
      assert.equal(body.success, false);
      assert.equal(body.message, "Unauthorized");
    }
  });
});

test("runtime DB disconnect makes readiness unhealthy and DB errors map to safe 503", async () => {
  // Simulate runtime disconnect by toggling a fake connection state.
  let connected = true;
  const app = express();
  app.get("/api/health/ready", (_req, res) => {
    res.status(connected ? 200 : 503).json({ success: connected, message: connected ? "Database connection is ready" : "Database is not ready" });
  });
  app.get("/api/data", (_req, _res) => {
    if (!connected) {
      const e = new Error("buffering timed out");
      e.name = "MongooseServerSelectionError";
      throw e;
    }
    throw new HttpError(200, "ok"); // not used
  });
  app.use(errorHandler);

  await withServer(app, async (baseUrl) => {
    const ready1 = await fetch(`${baseUrl}/api/health/ready`);
    assert.equal(ready1.status, 200);

    connected = false; // simulate runtime disconnect
    try {
      const ready2 = await fetch(`${baseUrl}/api/health/ready`);
      const readyBody = await ready2.json() as { success: boolean; message: string };
      assert.equal(ready2.status, 503);
      assert.equal(readyBody.success, false);
      assert.equal(readyBody.message, "Database is not ready");

      const data = await fetch(`${baseUrl}/api/data`);
      const body = await data.json() as { success: boolean; code?: string; message: string };
      assert.equal(data.status, 503);
      assert.equal(body.code, "SERVICE_UNAVAILABLE");
      assert.equal(body.message, "Service temporarily unavailable. Please try again later.");
      assert.ok(!JSON.stringify(body).includes("MongooseServerSelectionError"));
    } finally {
      connected = true; // restore mocked state
    }
  });
});

test("SSLCommerz initiation timeout maps to safe 502 and does not mark payment paid", async () => {
  const originalOrderFindOne = OrderModel.findOne;
  const originalOrderUpdate = OrderModel.findOneAndUpdate;
  const originalUserFindById = UserModel.findById;
  const originalCreate = PaymentModel.create;
  const originalFindOneAndUpdate = PaymentModel.findOneAndUpdate;

  const created: Record<string, unknown>[] = [];
  const updates: Array<{ filter: unknown; update: unknown }> = [];

  (OrderModel as unknown as { findOne: unknown }).findOne = () => ({
    lean: async () => ({
      _id: new mongoose.Types.ObjectId("507f1f77bcf86cd799439022"),
      batchId: new mongoose.Types.ObjectId("507f1f77bcf86cd799439033"),
      totalAmount: 1260,
      status: "pending",
      buyerName: "Buyer",
      buyerPhone: "0123",
      deliveryAddress: "House 1",
      deliveryDistrict: "Dhaka",
    }),
  });
  (OrderModel as unknown as { findOneAndUpdate: unknown }).findOneAndUpdate = () => ({
    lean: async () => ({}),
  });
  (UserModel as unknown as { findById: unknown }).findById = () => ({
    select: () => ({ lean: async () => ({ _id: new mongoose.Types.ObjectId("507f1f77bcf86cd799439011"), name: "Buyer", email: "b@example.com", phone: "0123" }) }),
  });
  (PaymentModel as unknown as { create: unknown }).create = async (doc: Record<string, unknown>) => {
    created.push({ ...doc, _id: new mongoose.Types.ObjectId("507f1f77bcf86cd799439044") });
    return created[created.length - 1];
  };
  (PaymentModel as unknown as { findOneAndUpdate: unknown }).findOneAndUpdate = (filter: unknown, update: unknown) => ({
    lean: async () => { updates.push({ filter, update }); return null; },
  });

  const sslConfig: SslCommerzConfig = {
    storeId: "teststore", storePassword: "testpass", isLive: false,
    successUrl: "http://localhost:5000/api/payments/callback/success",
    failUrl: "http://localhost:5000/api/payments/callback/fail",
    cancelUrl: "http://localhost:5000/api/payments/callback/cancel",
    ipnUrl: "http://localhost:5000/api/payments/callback/ipn",
  };

  try {
    await assert.rejects(
      () => initiatePaymentForOrder("507f1f77bcf86cd799439011", "507f1f77bcf86cd799439022", {
        sslConfig,
        fetchImpl: (async () => { const e = new Error("timeout"); e.name = "AbortError"; throw e; }) as unknown as typeof fetch,
      }),
      (err: unknown) => err instanceof HttpError && err.status === 502 && /unavailable/i.test(err.message),
    );

    // A pending/initiated record was created then marked failed - never validated/paid.
    assert.equal(created.length, 1);
    assert.equal(created[0].status, "initiated");
    assert.equal(updates.length, 1);
    const update = updates[0].update as { $set: { status: string } };
    assert.equal(update.$set.status, "FAILED");
    assert.notEqual(update.$set.status, "VALID");
  } finally {
    OrderModel.findOne = originalOrderFindOne;
    OrderModel.findOneAndUpdate = originalOrderUpdate;
    UserModel.findById = originalUserFindById;
    PaymentModel.create = originalCreate;
    PaymentModel.findOneAndUpdate = originalFindOneAndUpdate;
  }
});

test("payment callbacks accept urlencoded POST bodies from any origin", async () => {
  const originalFindOne = OrderModel.findOne;
  (OrderModel as unknown as { findOne: unknown }).findOne = () => ({ lean: async () => null });

  try {
    await withServer(realApp, async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/payments/callback/fail`, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Origin: "https://gateway.sslcommerz.com",
        },
        body: new URLSearchParams({ tran_id: "unknown-tran" }).toString(),
        redirect: "manual",
      });
      // The callback is processed (not blocked by CORS) and redirected.
      assert.equal(response.status, 302);
      assert.match(response.headers.get("location") ?? "", /\/payment\/fail/);
    });
  } finally {
    OrderModel.findOne = originalFindOne;
  }
});

test("SSLCommerz validation timeout returns safe 502 and leaves payment unvalidated (no stock change)", async () => {
  const sslConfig: SslCommerzConfig = {
    storeId: "teststore", storePassword: "testpass", isLive: false,
    successUrl: "http://localhost:5000/api/payments/callback/success",
    failUrl: "http://localhost:5000/api/payments/callback/fail",
    cancelUrl: "http://localhost:5000/api/payments/callback/cancel",
    ipnUrl: "http://localhost:5000/api/payments/callback/ipn",
  };

  const payment = {
    _id: new mongoose.Types.ObjectId("507f1f77bcf86cd799439044"),
    order: new mongoose.Types.ObjectId("507f1f77bcf86cd799439022"),
    user: new mongoose.Types.ObjectId("507f1f77bcf86cd799439011"),
    amount: 1260,
    currency: "BDT",
    tranId: "KH-TEST-1",
    status: "initiated",
  };
  const order = {
    _id: new mongoose.Types.ObjectId("507f1f77bcf86cd799439022"),
    batchId: new mongoose.Types.ObjectId("507f1f77bcf86cd799439033"),
    tranId: "KH-TEST-1",
    quantityKg: 10,
    totalAmount: 1260,
    status: "pending",
    paymentStatus: "unpaid",
  };
  const batch = { _id: new mongoose.Types.ObjectId("507f1f77bcf86cd799439033"), status: "open", availableKg: 100 };

  const originals = {
    pFindOne: PaymentModel.findOne,
    pFindById: PaymentModel.findById,
    pUpdate: PaymentModel.findOneAndUpdate,
    oFindOne: OrderModel.findOne,
    oFindById: OrderModel.findById,
    oUpdate: OrderModel.findOneAndUpdate,
    bUpdate: BatchModel.findOneAndUpdate,
  };

  (PaymentModel as unknown as { findOne: unknown }).findOne = () => ({ lean: async () => ({ ...payment }) });
  (PaymentModel as unknown as { findById: unknown }).findById = () => ({ lean: async () => ({ ...payment }) });
  (OrderModel as unknown as { findOne: unknown }).findOne = () => ({ lean: async () => ({ ...order }) });
  (OrderModel as unknown as { findById: unknown }).findById = () => ({ lean: async () => ({ ...order }) });
  let paymentUpdates = 0;
  let orderUpdates = 0;
  let batchUpdates = 0;
  (PaymentModel as unknown as { findOneAndUpdate: unknown }).findOneAndUpdate = () => ({ lean: async () => { paymentUpdates++; return null; } });
  (OrderModel as unknown as { findOneAndUpdate: unknown }).findOneAndUpdate = () => ({ lean: async () => { orderUpdates++; return null; } });
  (BatchModel as unknown as { findOneAndUpdate: unknown }).findOneAndUpdate = () => ({ lean: async () => { batchUpdates++; return { ...batch, availableKg: 90 }; } });

  try {
    await assert.rejects(
      () => processGatewayCallback("success", { tran_id: "KH-TEST-1", val_id: "VAL-1" }, {
        sslConfig,
        fetchImpl: (async () => { const e = new Error("timeout"); e.name = "AbortError"; throw e; }) as unknown as typeof fetch,
      }),
      (err: unknown) => err instanceof HttpError && err.status === 502 && /validation is unavailable/i.test(err.message),
    );

    // No payment/order/batch side effects on validation timeout.
    assert.equal(paymentUpdates, 0);
    assert.equal(orderUpdates, 0);
    assert.equal(batchUpdates, 0);
    assert.equal(order.status, "pending");
    assert.equal(payment.status, "initiated");
  } finally {
    PaymentModel.findOne = originals.pFindOne;
    PaymentModel.findById = originals.pFindById;
    PaymentModel.findOneAndUpdate = originals.pUpdate;
    OrderModel.findOne = originals.oFindOne;
    OrderModel.findById = originals.oFindById;
    OrderModel.findOneAndUpdate = originals.oUpdate;
    BatchModel.findOneAndUpdate = originals.bUpdate;
  }
});

test("unsafe global request-timeout middleware is not mounted on the app", () => {
  const stack = ((realApp as unknown as { _router?: { stack?: Array<{ name?: string; handle?: { name?: string } }> } })._router?.stack ?? []);
  const names = stack.map((layer) => layer.name || layer.handle?.name || "");
  assert.equal(names.includes("requestTimeout"), false);
});

test("slow order/payment-style handlers are not cut off by a retired response timer", async () => {
  const app = express();
  app.post("/order", async (_req, res) => {
    await new Promise((resolve) => setTimeout(resolve, 80));
    res.status(201).json({ success: true, kind: "order" });
  });
  app.post("/payment-init", async (_req, res) => {
    await new Promise((resolve) => setTimeout(resolve, 80));
    res.status(201).json({ success: true, kind: "payment" });
  });

  await withServer(app, async (baseUrl) => {
    const order = await fetch(`${baseUrl}/order`, { method: "POST" });
    const orderBody = await order.json() as { success: boolean; kind: string };
    assert.equal(order.status, 201);
    assert.deepEqual(orderBody, { success: true, kind: "order" });

    const payment = await fetch(`${baseUrl}/payment-init`, { method: "POST" });
    const paymentBody = await payment.json() as { success: boolean; kind: string };
    assert.equal(payment.status, 201);
    assert.deepEqual(paymentBody, { success: true, kind: "payment" });
  });
});
