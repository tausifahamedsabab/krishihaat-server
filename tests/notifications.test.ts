import assert from "node:assert/strict";
import { test } from "node:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import mongoose from "mongoose";

import { app } from "../src/app.js";
import { BatchModel } from "../src/modules/batches/batch.model.js";
import {
  buildNotificationFeed,
  getMyNotifications,
  markAllNotificationsRead,
} from "../src/modules/notifications/notification.service.js";
import { OrderModel } from "../src/modules/orders/order.model.js";
import { PaymentModel } from "../src/modules/payments/payment.model.js";
import { UserModel } from "../src/modules/users/user.model.js";
import type { AuthenticatedUser } from "../src/modules/users/user.types.js";

const BUYER_ID = "507f1f77bcf86cd799439011";
const OTHER_BUYER_ID = "507f1f77bcf86cd799439012";
const OPERATOR_ID = "507f1f77bcf86cd799439013";
const BATCH_ID = "507f1f77bcf86cd799439022";
const ORDER_ID = "507f1f77bcf86cd799439033";
const PAYMENT_ID = "507f1f77bcf86cd799439044";
const ADMIN_ID = "507f1f77bcf86cd799439055";
const PENDING_USER_ID = "507f1f77bcf86cd799439066";

function chain(result: unknown) {
  const value: Record<string, unknown> = {};
  for (const method of ["sort", "skip", "limit", "populate", "select"]) {
    value[method] = () => value;
  }
  value.lean = async () => result;
  return value;
}

function makeUser(role: AuthenticatedUser["role"], id: string, overrides: Partial<AuthenticatedUser> = {}): AuthenticatedUser {
  return {
    id,
    name: "Test User",
    email: "test@example.com",
    image: null,
    phone: null,
    district: null,
    address: null,
    farmName: null,
    role,
    isVerified: role === "operator",
    notificationsLastReadAt: null,
    ...overrides,
  };
}

function fakeOrder(overrides: Record<string, unknown> = {}) {
  return {
    _id: new mongoose.Types.ObjectId(ORDER_ID),
    user: new mongoose.Types.ObjectId(BUYER_ID),
    batchId: new mongoose.Types.ObjectId(BATCH_ID),
    quantityKg: 10,
    totalAmount: 1260,
    status: "pending",
    createdAt: new Date("2026-12-20T10:00:00Z"),
    updatedAt: new Date("2026-12-20T10:00:00Z"),
    ...overrides,
  };
}

function fakePayment(overrides: Record<string, unknown> = {}) {
  return {
    _id: new mongoose.Types.ObjectId(PAYMENT_ID),
    orderId: new mongoose.Types.ObjectId(ORDER_ID),
    user: new mongoose.Types.ObjectId(BUYER_ID),
    amount: 1260,
    currency: "BDT",
    tranId: "KH-TEST-1",
    status: "VALID",
    validatedAt: new Date("2026-12-20T11:00:00Z"),
    createdAt: new Date("2026-12-20T10:30:00Z"),
    updatedAt: new Date("2026-12-20T11:00:00Z"),
    ...overrides,
  };
}

function fakeBatch(overrides: Record<string, unknown> = {}) {
  return {
    _id: new mongoose.Types.ObjectId(BATCH_ID),
    title: "Bogura Potato, Winter Harvest Lot",
    cropName: "Organic Potato",
    status: "Dispatched",
    operator: new mongoose.Types.ObjectId(OPERATOR_ID),
    createdAt: new Date("2026-12-19T10:00:00Z"),
    updatedAt: new Date("2026-12-21T09:00:00Z"),
    ...overrides,
  };
}

test("buildNotificationFeed computes read state, summary, filters and stable ordering", () => {
  const events = [
    {
      id: "order_created:1",
      type: "order_created",
      category: "order" as const,
      title: "Pre-order placed",
      message: "10 kg awaiting payment.",
      createdAt: new Date("2026-12-20T10:00:00Z"),
      actionUrl: "/dashboard/user/orders",
    },
    {
      id: "payment_validated:1",
      type: "payment_validated",
      category: "payment" as const,
      title: "Payment confirmed",
      message: "BDT 1260 validated.",
      createdAt: new Date("2026-12-20T11:00:00Z"),
      actionUrl: "/dashboard/user/payments",
    },
  ];

  const feed = buildNotificationFeed(events, new Date("2026-12-20T10:30:00Z"), { limit: 20 });
  assert.equal(feed.summary.total, 2);
  assert.equal(feed.summary.unread, 1);
  assert.equal(feed.summary.read, 1);
  assert.equal(feed.notifications[0]?.id, "payment_validated:1");
  assert.equal(feed.notifications[0]?.isRead, false);
  assert.equal(feed.notifications[1]?.isRead, true);

  const unreadOnly = buildNotificationFeed(events, new Date("2026-12-20T10:30:00Z"), { limit: 20, unreadOnly: true });
  assert.equal(unreadOnly.notifications.length, 1);
  assert.equal(unreadOnly.summary.total, 2, "summary reflects the full feed before filters");

  const byCategory = buildNotificationFeed(events, null, { limit: 20, category: "payment" });
  assert.equal(byCategory.notifications.length, 1);
  assert.equal(byCategory.notifications[0]?.category, "payment");
});

test("buyer feed only derives from the buyer's own orders and payments", async () => {
  const originalOrderFind = OrderModel.find;
  const originalPaymentFind = PaymentModel.find;
  const originalBatchFind = BatchModel.find;
  const capturedOrderFilter: Record<string, unknown>[] = [];
  const capturedPaymentFilter: Record<string, unknown>[] = [];

  (OrderModel as unknown as { find: unknown }).find = (filter: Record<string, unknown>) => {
    capturedOrderFilter.push(filter);
    return chain([fakeOrder()]);
  };
  (PaymentModel as unknown as { find: unknown }).find = (filter: Record<string, unknown>) => {
    capturedPaymentFilter.push(filter);
    return chain([fakePayment()]);
  };
  (BatchModel as unknown as { find: unknown }).find = () => chain([fakeBatch()]);

  try {
    const result = await getMyNotifications(makeUser("user", BUYER_ID), { limit: 20 });
    const types = result.notifications.map((item) => item.type);

    assert.ok(types.includes("order_created"));
    assert.ok(types.includes("payment_validated"));
    assert.ok(types.includes("order_batch_status"));
    assert.equal(String(capturedOrderFilter[0]?.user), BUYER_ID);
    assert.equal(String(capturedPaymentFilter[0]?.user), BUYER_ID);
    assert.equal(
      new Set(result.notifications.map((item) => item.id)).size,
      result.notifications.length,
      "notification ids must be unique",
    );
  } finally {
    OrderModel.find = originalOrderFind;
    PaymentModel.find = originalPaymentFind;
    BatchModel.find = originalBatchFind;
  }
});

test("buyer refund-pending order does not duplicate as order-cancelled", async () => {
  const originalOrderFind = OrderModel.find;
  const originalPaymentFind = PaymentModel.find;
  const originalBatchFind = BatchModel.find;

  (OrderModel as unknown as { find: unknown }).find = () =>
    chain([
      fakeOrder({
        status: "cancelled",
        paymentStatus: "refund_pending",
        updatedAt: new Date("2026-12-21T10:00:00Z"),
      }),
    ]);
  (PaymentModel as unknown as { find: unknown }).find = () =>
    chain([fakePayment({ updatedAt: new Date("2026-12-21T10:00:00Z") })]);
  (BatchModel as unknown as { find: unknown }).find = () =>
    chain([fakeBatch({ status: "cancelled", updatedAt: new Date("2026-12-21T10:00:00Z") })]);

  try {
    const result = await getMyNotifications(makeUser("user", BUYER_ID), { limit: 20 });
    const types = result.notifications.map((item) => item.type);
    assert.ok(types.includes("order_refund_pending"));
    assert.ok(!types.includes("order_cancelled"), "refund event already represents this state");
    assert.equal(new Set(result.notifications.map((item) => item.id)).size, result.notifications.length);
  } finally {
    OrderModel.find = originalOrderFind;
    PaymentModel.find = originalPaymentFind;
    BatchModel.find = originalBatchFind;
  }
});

test("operator feed only references their own batches and their orders/payments", async () => {
  const originalBatchFind = BatchModel.find;
  const originalOrderFind = OrderModel.find;
  const originalPaymentFind = PaymentModel.find;
  const capturedBatchFilter: Record<string, unknown>[] = [];
  const capturedPaymentFilter: Record<string, unknown>[] = [];

  (BatchModel as unknown as { find: unknown }).find = (filter: Record<string, unknown>) => {
    capturedBatchFilter.push(filter);
    return chain([fakeBatch()]);
  };
  (OrderModel as unknown as { find: unknown }).find = () => chain([fakeOrder()]);
  (PaymentModel as unknown as { find: unknown }).find = (filter: Record<string, unknown>) => {
    capturedPaymentFilter.push(filter);
    return chain([fakePayment()]);
  };

  try {
    const result = await getMyNotifications(makeUser("operator", OPERATOR_ID), { limit: 20 });
    const types = result.notifications.map((item) => item.type);

    assert.ok(types.includes("order_created"));
    assert.ok(types.includes("payment_validated"));
    assert.ok(types.includes("batch_status"));
    assert.equal(String(capturedBatchFilter[0]?.operator), OPERATOR_ID);
    // Payments are queried by the fetched order ids, never by client input.
    const paymentFilter = capturedPaymentFilter[0] as unknown as { orderId?: { $in: unknown[] } } | undefined;
    assert.equal(String(paymentFilter?.orderId?.$in[0]), ORDER_ID);
    // Notification messages must not leak buyer contact details.
    assert.ok(!JSON.stringify(result.notifications).includes("@example.com"));
  } finally {
    BatchModel.find = originalBatchFind;
    OrderModel.find = originalOrderFind;
    PaymentModel.find = originalPaymentFind;
  }
});

test("admin feed surfaces pending operators and refund-pending orders only", async () => {
  const originalUserFind = UserModel.find;
  const originalOrderFind = OrderModel.find;
  const originalPaymentFind = PaymentModel.find;
  const capturedUserFilter: Record<string, unknown>[] = [];

  (UserModel as unknown as { find: unknown }).find = (filter: Record<string, unknown>) => {
    capturedUserFilter.push(filter);
    return chain([
      {
        _id: new mongoose.Types.ObjectId(PENDING_USER_ID),
        name: "Pending Farmer",
        farmName: "Pending Farms",
        createdAt: new Date("2026-12-19T10:00:00Z"),
      },
    ]);
  };
  (OrderModel as unknown as { find: unknown }).find = (filter: Record<string, unknown>) => {
    if (filter.paymentStatus === "refund_pending") {
      return chain([
        {
          _id: new mongoose.Types.ObjectId(ORDER_ID),
          totalAmount: 1260,
          updatedAt: new Date("2026-12-21T10:00:00Z"),
        },
      ]);
    }
    return chain([]);
  };
  (PaymentModel as unknown as { find: unknown }).find = () => chain([]);

  try {
    const result = await getMyNotifications(makeUser("admin", ADMIN_ID, { isVerified: true }), { limit: 20 });
    const types = result.notifications.map((item) => item.type);

    assert.ok(types.includes("operator_pending"));
    assert.ok(types.includes("payment_refund_pending"));
    assert.equal(capturedUserFilter[0]?.role, "user");
    assert.equal(capturedUserFilter[0]?.isVerified, false);
  } finally {
    UserModel.find = originalUserFind;
    OrderModel.find = originalOrderFind;
    PaymentModel.find = originalPaymentFind;
  }
});

test("empty feed returns a valid empty response", async () => {
  const originalOrderFind = OrderModel.find;
  const originalPaymentFind = PaymentModel.find;
  const originalBatchFind = BatchModel.find;

  (OrderModel as unknown as { find: unknown }).find = () => chain([]);
  (PaymentModel as unknown as { find: unknown }).find = () => chain([]);
  (BatchModel as unknown as { find: unknown }).find = () => chain([]);

  try {
    const result = await getMyNotifications(makeUser("user", BUYER_ID), { limit: 20 });
    assert.deepEqual(result.notifications, []);
    assert.deepEqual(result.summary, { total: 0, unread: 0, read: 0 });
  } finally {
    OrderModel.find = originalOrderFind;
    PaymentModel.find = originalPaymentFind;
    BatchModel.find = originalBatchFind;
  }
});

test("missing related batch records do not crash the buyer feed", async () => {
  const originalOrderFind = OrderModel.find;
  const originalPaymentFind = PaymentModel.find;
  const originalBatchFind = BatchModel.find;

  (OrderModel as unknown as { find: unknown }).find = () => chain([fakeOrder()]);
  (PaymentModel as unknown as { find: unknown }).find = () => chain([]);
  (BatchModel as unknown as { find: unknown }).find = () => chain([]);

  try {
    const result = await getMyNotifications(makeUser("user", BUYER_ID), { limit: 20 });
    assert.ok(result.notifications.some((item) => item.type === "order_created"));
  } finally {
    OrderModel.find = originalOrderFind;
    PaymentModel.find = originalPaymentFind;
    BatchModel.find = originalBatchFind;
  }
});

test("markAllNotificationsRead updates only the authenticated user's lastReadAt", async () => {
  const originalFindByIdAndUpdate = UserModel.findByIdAndUpdate;
  const originalOrderFind = OrderModel.find;
  const originalPaymentFind = PaymentModel.find;
  const originalBatchFind = BatchModel.find;
  let capturedId: string | null = null;
  let capturedUpdate: Record<string, unknown> | null = null;

  (UserModel as unknown as { findByIdAndUpdate: unknown }).findByIdAndUpdate = (
    id: string,
    update: Record<string, unknown>,
  ) => {
    capturedId = id;
    capturedUpdate = update;
    return {
      lean: async () => ({
        _id: new mongoose.Types.ObjectId(BUYER_ID),
        name: "Buyer",
        email: "buyer@example.com",
        emailVerified: false,
        image: null,
        role: "user",
        isVerified: false,
        notificationsLastReadAt: new Date("2026-12-22T10:00:00Z"),
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
    };
  };
  (OrderModel as unknown as { find: unknown }).find = () => chain([fakeOrder()]);
  (PaymentModel as unknown as { find: unknown }).find = () => chain([]);
  (BatchModel as unknown as { find: unknown }).find = () => chain([fakeBatch({ status: "Open" })]);

  try {
    const result = await markAllNotificationsRead(BUYER_ID);
    assert.equal(capturedId, BUYER_ID);
    const setClause = (capturedUpdate as unknown as { $set: Record<string, unknown> }).$set;
    assert.ok(setClause.notificationsLastReadAt instanceof Date);
    assert.equal(result.unread, 0);
  } finally {
    UserModel.findByIdAndUpdate = originalFindByIdAndUpdate;
    OrderModel.find = originalOrderFind;
    PaymentModel.find = originalPaymentFind;
    BatchModel.find = originalBatchFind;
  }
});

test("notifications routes reject unauthenticated requests with 401", async () => {
  const server = app.listen(0);
  try {
    const address = server.address();
    assert.ok(address !== null && typeof address === "object");
    const baseUrl = `http://127.0.0.1:${address.port}`;

    const feedResponse = await fetch(`${baseUrl}/api/notifications/my`);
    assert.equal(feedResponse.status, 401);

    const readResponse = await fetch(`${baseUrl}/api/notifications/read`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userId: OTHER_BUYER_ID }),
    });
    assert.equal(readResponse.status, 401);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => {
      server.close((error?: Error) => (error ? reject(error) : resolve()));
    });
  }
});

test("no sixth application collection model exists", () => {
  const modulesDir = join(process.cwd(), "src", "modules");
  const modelFiles: string[] = [];

  function walk(dir: string): void {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".model.ts")) modelFiles.push(entry.name);
    }
  }
  walk(modulesDir);

  assert.deepEqual(modelFiles.sort(), [
    "batch.model.ts",
    "crop.model.ts",
    "order.model.ts",
    "payment.model.ts",
    "user.model.ts",
  ]);

  const userModelSource = readFileSync(join(modulesDir, "users", "user.model.ts"), "utf8");
  assert.ok(userModelSource.includes('collection: "users"'));
});
