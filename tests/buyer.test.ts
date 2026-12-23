import assert from "node:assert/strict";
import { test } from "node:test";

import mongoose from "mongoose";

import { BatchModel } from "../src/modules/batches/batch.model.js";
import { OrderModel } from "../src/modules/orders/order.model.js";
import { PaymentModel } from "../src/modules/payments/payment.model.js";
import {
  calculateOrderAmounts,
  createBuyerOrder,
  createBuyerOrderAndStartPayment,
  getBuyerOrderById,
  getBuyerOrderStats,
  listBuyerOrders,
  parseBuyerOrderInput,
  serializeOrder,
  validateBatchForOrder,
  validateOrderQuantity,
} from "../src/modules/orders/order.service.js";
import { HttpError } from "../src/common/http-error.js";
import { listBuyerPayments } from "../src/modules/payments/payment.service.js";
import type { SslCommerzConfig } from "../src/modules/payments/sslcommerz.service.js";
import { createPreorderExpiryCronHandler } from "../src/modules/orders/preorder-expiry.cron.js";
import {
  processExpiredPreorderAllocations,
  processPreorderAllocations,
} from "../src/modules/orders/preorder.service.js";
import { UserModel } from "../src/modules/users/user.model.js";
import { updateOwnProfile } from "../src/modules/users/user.service.js";

const USER_ID = "507f1f77bcf86cd799439011";
const BATCH_ID = "507f1f77bcf86cd799439022";

function fakeBatch(overrides: Record<string, unknown> = {}) {
  return {
    _id: new mongoose.Types.ObjectId(BATCH_ID),
    title: "Rajshahi Himsagar Mango, Early Harvest",
    crop: new mongoose.Types.ObjectId(),
    cropName: "Himsagar Mango",
    operator: new mongoose.Types.ObjectId(),
    farmName: "Barind Mango Growers",
    district: "Chapainawabganj",
    harvestDate: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    pricePerKg: 120,
    deliveryCharge: 60,
    minOrderKg: 5,
    totalKg: 1000,
    availableKg: 840,
    status: "open",
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

const validInput = {
  batchId: BATCH_ID,
  quantityKg: 10,
  delivery: {
    fullName: "Rahim Uddin",
    phone: "0123456789",
    district: "Dhaka",
    address: "House 1, Road 2, Banani",
  },
};

function stubChain(result: unknown) {
  const chain: Record<string, unknown> = {};
  for (const method of ["sort", "skip", "limit", "populate"]) {
    chain[method] = () => chain;
  }
  chain.lean = async () => result;
  return chain;
}

test("calculateOrderAmounts computes server-side totals", () => {
  const amounts = calculateOrderAmounts(
    { pricePerKg: 120, deliveryCharge: 60, minOrderKg: 5, availableKg: 840 },
    10,
  );
  assert.equal(amounts.subtotal, 1200);
  assert.equal(amounts.totalAmount, 1260);
});

test("parseBuyerOrderInput rejects non-whole and non-positive quantities", () => {
  assert.throws(() => parseBuyerOrderInput({ ...validInput, quantityKg: 2.5 }), /whole number/);
  assert.throws(() => parseBuyerOrderInput({ ...validInput, quantityKg: 0 }), /whole number/);
  assert.throws(() => parseBuyerOrderInput({ ...validInput, quantityKg: "10" }), /whole number/);
});

test("parseBuyerOrderInput requires complete delivery details", () => {
  assert.throws(
    () => parseBuyerOrderInput({ ...validInput, delivery: { fullName: "Rahim" } }),
    /Field "phone" is required/,
  );
});

test("validateOrderQuantity enforces minimum and available quantity", () => {
  assert.throws(() => validateOrderQuantity(fakeBatch(), 3), /Minimum order/);
  assert.throws(() => validateOrderQuantity(fakeBatch(), 9999), /Only 840 kg is available/);
  validateOrderQuantity(fakeBatch(), 10);
});

test("validateBatchForOrder requires an open batch with an unpassed harvest date", () => {
  assert.doesNotThrow(() => validateBatchForOrder(fakeBatch({ status: "open" }) as never));
  // The harvest day itself has not "passed".
  assert.doesNotThrow(() =>
    validateBatchForOrder(fakeBatch({ status: "open", harvestDate: new Date() }) as never),
  );
  // Dispatched, Delivered and Cancelled batches cannot be ordered.
  for (const status of ["dispatched", "delivered", "cancelled"]) {
    assert.throws(() => validateBatchForOrder(fakeBatch({ status }) as never), /not open for orders/);
  }
  // A passed harvest date cannot be ordered, regardless of listingType.
  for (const listingType of ["ready", "upcoming", undefined]) {
    assert.throws(
      () =>
        validateBatchForOrder(
          fakeBatch({ harvestDate: new Date(Date.now() - 86400000), listingType }) as never,
        ),
      /harvest date for this batch has passed/,
    );
  }
  assert.throws(() => validateBatchForOrder(null), /not found/);
});

test("createBuyerOrder creates a pending/unpaid order without touching batch stock", async () => {
  const originalFindById = BatchModel.findById;
  const originalUserFindById = UserModel.findById;
  const originalCreate = OrderModel.create;
  let captured: Record<string, unknown> | null = null;
  let batchUpdateCalled = false;

  (BatchModel as unknown as { findById: unknown }).findById = () => ({
    lean: async () => fakeBatch(),
  });
  (BatchModel as unknown as { findByIdAndUpdate: unknown }).findByIdAndUpdate = () => {
    batchUpdateCalled = true;
    throw new Error("batch stock must not be updated on pending order creation");
  };
  (UserModel as unknown as { findById: unknown }).findById = () => ({
    select: () => ({
      lean: async () => ({ name: "Buyer One", email: "buyer@example.com" }),
    }),
  });
  (OrderModel as unknown as { create: unknown }).create = async (doc: Record<string, unknown>) => {
    captured = doc;
    return {
      toObject: () => ({
        _id: new mongoose.Types.ObjectId(),
        ...doc,
        user: new mongoose.Types.ObjectId(USER_ID),
        batchId: new mongoose.Types.ObjectId(BATCH_ID),
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
    };
  };

  try {
    const order = await createBuyerOrder(USER_ID, validInput);
    assert.equal(order.status, "pending");
    assert.equal(order.paymentStatus, "unpaid");
    assert.equal(order.totalAmount, 1260);
    assert.equal(order.pricePerKg, 120);
    // Buyer identity always comes from the authenticated user.
    assert.equal(order.buyerName, "Buyer One");
    assert.equal(order.buyerEmail, "buyer@example.com");
    assert.equal(order.deliveryDistrict, "Dhaka");
    assert.equal(order.deliveryAddress, "House 1, Road 2, Banani");
    assert.equal((captured as unknown as Record<string, unknown> | null)?.status, "pending");
    assert.equal((captured as unknown as Record<string, unknown> | null)?.paymentStatus, "unpaid");
    assert.equal(batchUpdateCalled, false);
  } finally {
    BatchModel.findById = originalFindById;
    UserModel.findById = originalUserFindById;
    OrderModel.create = originalCreate;
    delete (BatchModel as unknown as { findByIdAndUpdate?: unknown }).findByIdAndUpdate;
  }
});

function stubOrderCreation(batchOverrides: Record<string, unknown>) {
  const originalFindById = BatchModel.findById;
  const originalUserFindById = UserModel.findById;
  const originalCreate = OrderModel.create;
  let captured: Record<string, unknown> | null = null;

  (BatchModel as unknown as { findById: unknown }).findById = () => ({
    lean: async () => fakeBatch(batchOverrides),
  });
  (UserModel as unknown as { findById: unknown }).findById = () => ({
    select: () => ({
      lean: async () => ({ name: "Buyer One", email: "buyer@example.com" }),
    }),
  });
  (OrderModel as unknown as { create: unknown }).create = async (doc: Record<string, unknown>) => {
    captured = doc;
    return {
      toObject: () => ({
        _id: new mongoose.Types.ObjectId(),
        ...doc,
        user: new mongoose.Types.ObjectId(USER_ID),
        batchId: new mongoose.Types.ObjectId(BATCH_ID),
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
    };
  };

  return {
    captured: () => captured,
    restore() {
      BatchModel.findById = originalFindById;
      UserModel.findById = originalUserFindById;
      OrderModel.create = originalCreate;
    },
  };
}

test("createBuyerOrder sells available stock as a Normal Order regardless of listingType", async () => {
  for (const overrides of [
    { listingType: "ready", harvestDate: new Date() },
    { listingType: "upcoming", harvestDate: new Date() },
    {}, // legacy batch without listingType
  ]) {
    const flow = stubOrderCreation(overrides);
    try {
      const order = await createBuyerOrder(USER_ID, validInput);
      assert.equal(order.orderType, "normal");
      assert.equal(flow.captured()?.orderType, "normal");
      assert.equal(flow.captured()?.preorderState, undefined);
    } finally {
      flow.restore();
    }
  }
});

test("createBuyerOrder refuses a stocked-out batch by default (PDF Sold Out)", async () => {
  const flow = stubOrderCreation({ availableKg: 0 });
  try {
    await assert.rejects(
      createBuyerOrder(USER_ID, validInput, { allowStockOutPreorder: false }),
      /sold out/,
    );
  } finally {
    flow.restore();
  }
});

test("createBuyerOrder queues a Preorder when stock-out preorder is enabled", async () => {
  const flow = stubOrderCreation({ availableKg: 0, listingType: "upcoming" });
  try {
    const order = await createBuyerOrder(USER_ID, validInput, { allowStockOutPreorder: true });
    assert.equal(order.orderType, "preorder");
    assert.equal(order.preorderState, "queued");
    assert.equal(flow.captured()?.orderType, "preorder");
    assert.equal(flow.captured()?.preorderState, "queued");
  } finally {
    flow.restore();
  }
});

test("client-supplied orderType and preorderState are ignored", async () => {
  const parsed = parseBuyerOrderInput({
    ...validInput,
    orderType: "normal",
    preorderState: "allocated",
  });
  assert.equal("orderType" in parsed, false);
  assert.equal("preorderState" in parsed, false);

  // A stocked-out batch still queues a preorder (when the extra feature is
  // enabled) even if the client asks for a normal order.
  const flow = stubOrderCreation({ availableKg: 0 });
  try {
    const order = await createBuyerOrder(
      USER_ID,
      parseBuyerOrderInput({ ...validInput, orderType: "normal" }),
      { allowStockOutPreorder: true },
    );
    assert.equal(order.orderType, "preorder");
    assert.equal(order.preorderState, "queued");
  } finally {
    flow.restore();
  }
});

test("stored order type stays a snapshot when the batch listing type changes later", () => {
  const order = {
    _id: new mongoose.Types.ObjectId(),
    user: new mongoose.Types.ObjectId(USER_ID),
    batch: {
      _id: new mongoose.Types.ObjectId(BATCH_ID),
      title: "Rajshahi Himsagar Mango, Early Harvest",
      cropName: "Himsagar Mango",
      district: "Chapainawabganj",
      harvestDate: new Date(),
      farmName: "Barind Mango Growers",
      status: "open",
      listingType: "upcoming", // batch reclassified after the order was placed
    },
    quantityKg: 10,
    pricePerKg: 120,
    deliveryCharge: 60,
    totalAmount: 1260,
    status: "pending",
    orderType: "normal", // snapshot taken while the batch was ready
    buyerName: "Rahim Uddin",
    buyerPhone: "0123456789",
    deliveryDistrict: "Dhaka",
    deliveryAddress: "House 1",
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  const serialized = serializeOrder(order as unknown as Parameters<typeof serializeOrder>[0]);
  assert.equal(serialized.orderType, "normal");
});

test("legacy orders without orderType serialize as preorder", () => {
  const legacy = {
    _id: new mongoose.Types.ObjectId(),
    user: new mongoose.Types.ObjectId(USER_ID),
    batch: new mongoose.Types.ObjectId(BATCH_ID),
    quantityKg: 10,
    unitPricePerKg: 120,
    deliveryCharge: 60,
    totalAmount: 1260,
    status: "paid",
    delivery: { fullName: "Rahim Uddin", phone: "0123456789", district: "Dhaka", address: "House 1" },
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  const serialized = serializeOrder(legacy as unknown as Parameters<typeof serializeOrder>[0]);
  assert.equal(serialized.orderType, "preorder");
});

test("ready batches create Normal Orders with today's harvest date", async () => {
  const flow = stubOrderCreation({ listingType: "ready", harvestDate: new Date() });
  try {
    const order = await createBuyerOrder(USER_ID, validInput);
    assert.equal(order.orderType, "normal");
    assert.equal(flow.captured()?.orderType, "normal");
  } finally {
    flow.restore();
  }
});

test("harvest date gates ordering even for ready batches", async () => {
  // PDF rule: a buyer can order only if the harvest date has not passed.
  for (const overrides of [
    { listingType: "upcoming", harvestDate: new Date("2020-01-01") },
    { listingType: "ready", harvestDate: new Date("2020-01-01") },
    { harvestDate: new Date("2020-01-01") },
  ]) {
    const flow = stubOrderCreation(overrides);
    try {
      await assert.rejects(createBuyerOrder(USER_ID, validInput), /harvest date for this batch has passed/);
    } finally {
      flow.restore();
    }
  }
});

test("stocked batches keep quantity and terminal-status validations", async () => {
  assert.throws(
    () => validateBatchForOrder(fakeBatch({ status: "delivered" }) as never),
    /not open for orders/,
  );

  const flow = stubOrderCreation({ availableKg: 5 });
  try {
    await assert.rejects(createBuyerOrder(USER_ID, validInput), /Only 5 kg is available/);
  } finally {
    flow.restore();
  }
});

test("createBuyerOrder rejects an unknown batch id format with 404", async () => {
  await assert.rejects(
    createBuyerOrder(USER_ID, { ...validInput, batchId: "not-an-id" }),
    /not found/,
  );
});

const sslConfig: SslCommerzConfig = {
  storeId: "teststore",
  storePassword: "testpass",
  isLive: false,
  successUrl: "http://localhost:5000/api/payments/callback/success",
  failUrl: "http://localhost:5000/api/payments/callback/fail",
  cancelUrl: "http://localhost:5000/api/payments/callback/cancel",
  ipnUrl: "http://localhost:5000/api/payments/callback/ipn",
};

function stubOrderWithPayment(options: { availableKg?: number } = {}) {
  const originals = {
    batchFindById: BatchModel.findById,
    userFindById: UserModel.findById,
    orderCreate: OrderModel.create,
    orderFindOne: OrderModel.findOne,
    orderFindOneAndUpdate: OrderModel.findOneAndUpdate,
    paymentCreate: PaymentModel.create,
    paymentFindOneAndUpdate: PaymentModel.findOneAndUpdate,
  };
  const orderId = new mongoose.Types.ObjectId();
  const createdOrders: Record<string, unknown>[] = [];
  const createdPayments: Record<string, unknown>[] = [];
  const paymentUpdates: Array<{ filter: Record<string, unknown>; update: Record<string, unknown> }> = [];

  (BatchModel as unknown as { findById: unknown }).findById = () => ({
    lean: async () => fakeBatch({ availableKg: options.availableKg ?? 840 }),
  });
  (UserModel as unknown as { findById: unknown }).findById = () => ({
    select: () => ({
      lean: async () => ({
        _id: new mongoose.Types.ObjectId(USER_ID),
        name: "Buyer One",
        email: "buyer@example.com",
        phone: "0123456789",
      }),
    }),
  });
  (OrderModel as unknown as { create: unknown }).create = async (doc: Record<string, unknown>) => {
    createdOrders.push(doc);
    return {
      toObject: () => ({
        _id: orderId,
        ...doc,
        user: new mongoose.Types.ObjectId(USER_ID),
        batchId: new mongoose.Types.ObjectId(BATCH_ID),
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
    };
  };
  (OrderModel as unknown as { findOne: unknown }).findOne = () => ({
    lean: async () => ({
      _id: orderId,
      batchId: new mongoose.Types.ObjectId(BATCH_ID),
      totalAmount: 1260,
      status: "pending",
      buyerName: "Buyer One",
      buyerPhone: "0123456789",
      deliveryAddress: "House 1, Road 2, Banani",
      deliveryDistrict: "Dhaka",
      operatorEmail: "operator@example.com",
      cropName: "Himsagar Mango",
    }),
  });
  (OrderModel as unknown as { findOneAndUpdate: unknown }).findOneAndUpdate = () => ({
    lean: async () => ({}),
  });
  (PaymentModel as unknown as { create: unknown }).create = async (doc: Record<string, unknown>) => {
    createdPayments.push(doc);
    return { _id: new mongoose.Types.ObjectId(), ...doc };
  };
  (PaymentModel as unknown as { findOneAndUpdate: unknown }).findOneAndUpdate = (
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
  ) => {
    paymentUpdates.push({ filter, update });
    return { lean: async () => ({}) };
  };

  return {
    createdOrders,
    createdPayments,
    paymentUpdates,
    restore() {
      BatchModel.findById = originals.batchFindById;
      UserModel.findById = originals.userFindById;
      OrderModel.create = originals.orderCreate;
      OrderModel.findOne = originals.orderFindOne;
      OrderModel.findOneAndUpdate = originals.orderFindOneAndUpdate;
      PaymentModel.create = originals.paymentCreate;
      PaymentModel.findOneAndUpdate = originals.paymentFindOneAndUpdate;
    },
  };
}

function gatewayFetch(gatewayUrl = "https://sandbox.sslcommerz.com/pay-now") {
  return (async () => ({
    ok: true,
    status: 200,
    json: async () => ({ status: "SUCCESS", GatewayPageURL: gatewayUrl }),
  })) as unknown as typeof fetch;
}

test("createBuyerOrderAndStartPayment saves the order and returns the GatewayPageURL in one call", async () => {
  const flow = stubOrderWithPayment();
  try {
    const result = await createBuyerOrderAndStartPayment(USER_ID, validInput, {
      paymentDeps: { sslConfig, fetchImpl: gatewayFetch() },
    });

    assert.equal(result.order.status, "pending");
    assert.equal(result.order.paymentStatus, "unpaid");
    assert.equal(result.payment?.gatewayUrl, "https://sandbox.sslcommerz.com/pay-now");
    assert.equal(flow.createdOrders.length, 1);
    assert.equal(flow.createdPayments.length, 1);
    assert.equal(flow.createdPayments[0].status, "initiated");
    assert.equal(flow.createdPayments[0].amount, 1260);
    assert.ok(flow.createdPayments[0].tranId);
  } finally {
    flow.restore();
  }
});

test("createBuyerOrderAndStartPayment generates a unique tranId per order", async () => {
  const tranIds: string[] = [];
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const flow = stubOrderWithPayment();
    try {
      await createBuyerOrderAndStartPayment(USER_ID, validInput, {
        paymentDeps: { sslConfig, fetchImpl: gatewayFetch() },
      });
      tranIds.push(String(flow.createdPayments[0].tranId));
    } finally {
      flow.restore();
    }
  }

  assert.equal(tranIds.length, 2);
  assert.notEqual(tranIds[0], tranIds[1]);
});

test("createBuyerOrderAndStartPayment keeps the order retryable when the gateway fails", async () => {
  const flow = stubOrderWithPayment();
  try {
    await assert.rejects(
      createBuyerOrderAndStartPayment(USER_ID, validInput, {
        paymentDeps: {
          sslConfig,
          fetchImpl: (async () => ({
            ok: true,
            status: 200,
            json: async () => ({ status: "FAILED" }),
          })) as unknown as typeof fetch,
        },
      }),
      (error: unknown) =>
        error instanceof HttpError &&
        error.status === 502 &&
        error.code === "ORDER_SAVED_PAYMENT_FAILED" &&
        /retry the payment from My Orders/i.test(error.message),
    );

    // The order is kept so the buyer can retry from My Orders.
    assert.equal(flow.createdOrders.length, 1);
    // The failed gateway attempt is recorded as FAILED, never left initiated.
    assert.equal(flow.createdPayments[0].status, "initiated");
    assert.equal(
      (flow.paymentUpdates.at(-1)?.update.$set as Record<string, unknown> | undefined)?.status,
      "FAILED",
    );
  } finally {
    flow.restore();
  }
});

test("createBuyerOrderAndStartPayment leaves a queued preorder unpaid (no gateway session)", async () => {
  const flow = stubOrderWithPayment({ availableKg: 0 });
  try {
    const result = await createBuyerOrderAndStartPayment(USER_ID, validInput, {
      allowStockOutPreorder: true,
      paymentDeps: { sslConfig, fetchImpl: gatewayFetch() },
    });

    assert.equal(result.order.preorderState, "queued");
    assert.equal(result.payment, null);
    assert.equal(flow.createdPayments.length, 0);
  } finally {
    flow.restore();
  }
});

test("listBuyerOrders always scopes the query to the requesting user", async () => {
  const originalFind = OrderModel.find;
  const originalCount = OrderModel.countDocuments;
  let capturedFilter: Record<string, unknown> | null = null;

  (OrderModel as unknown as { find: unknown }).find = (filter: Record<string, unknown>) => {
    capturedFilter = filter;
    return stubChain([]);
  };
  (OrderModel as unknown as { countDocuments: unknown }).countDocuments = async () => 0;

  try {
    const result = await listBuyerOrders(USER_ID, { page: 1, limit: 10 });
    assert.equal(String((capturedFilter as unknown as Record<string, unknown> | null)?.user), USER_ID);
    assert.equal(result.pagination.total, 0);
    assert.deepEqual(result.data, []);
  } finally {
    OrderModel.find = originalFind;
    OrderModel.countDocuments = originalCount;
  }
});

test("getBuyerOrderById returns null for another user's order", async () => {
  const originalFindOne = OrderModel.findOne;
  (OrderModel as unknown as { findOne: unknown }).findOne = () => stubChain(null);

  try {
    const order = await getBuyerOrderById(USER_ID, "507f1f77bcf86cd799439099");
    assert.equal(order, null);
  } finally {
    OrderModel.findOne = originalFindOne;
  }
});

test("listBuyerPayments always scopes the query to the requesting user", async () => {
  const originalFind = PaymentModel.find;
  const originalCount = PaymentModel.countDocuments;
  let capturedFilter: Record<string, unknown> | null = null;

  (PaymentModel as unknown as { find: unknown }).find = (filter: Record<string, unknown>) => {
    capturedFilter = filter;
    return stubChain([]);
  };
  (PaymentModel as unknown as { countDocuments: unknown }).countDocuments = async () => 0;

  try {
    await listBuyerPayments(USER_ID, { page: 1, limit: 10 });
    const filter = capturedFilter as unknown as Record<string, unknown> | null;
    assert.equal(String(filter?.user), USER_ID);
    // The internal pre-gateway state is never listed.
    assert.deepEqual(filter?.status, { $ne: "initiated" });
    await assert.rejects(
      listBuyerPayments(USER_ID, { page: 1, limit: 10, status: "initiated" }),
      /Status must be one of: VALID, FAILED, CANCELLED/,
    );
  } finally {
    PaymentModel.find = originalFind;
    PaymentModel.countDocuments = originalCount;
  }
});

test("getBuyerOrderStats uses aggregation results and defaults to zeroes", async () => {
  const originalAggregate = OrderModel.aggregate;
  const originalFind = OrderModel.find;

  (OrderModel as unknown as { aggregate: unknown }).aggregate = async () => [
    { totalOrders: 4, activeOrders: 2, pendingOrders: 1, paidOrders: 1, cancelledOrders: 1, refundPendingOrders: 1, totalPaidAmount: 1260 },
  ];
  (OrderModel as unknown as { find: unknown }).find = () => stubChain([]);

  try {
    const stats = await getBuyerOrderStats(USER_ID);
    assert.equal(stats.totalOrders, 4);
    assert.equal(stats.activeOrders, 2);
    assert.equal(stats.totalPaidAmount, 1260);
    assert.deepEqual(stats.recentOrders, []);
  } finally {
    OrderModel.aggregate = originalAggregate;
    OrderModel.find = originalFind;
  }
});

test("updateOwnProfile never writes role or isVerified", async () => {
  const originalUpdate = UserModel.findByIdAndUpdate;
  let capturedUpdate: Record<string, unknown> | null = null;

  (UserModel as unknown as { findByIdAndUpdate: unknown }).findByIdAndUpdate = (
    _id: string,
    update: Record<string, unknown>,
  ) => {
    capturedUpdate = update;
    return {
      lean: async () => ({
        _id: new mongoose.Types.ObjectId(USER_ID),
        name: "New Name",
        email: "buyer@example.com",
        emailVerified: false,
        image: null,
        phone: "0123456789",
        district: "Dhaka",
        address: null,
        farmName: null,
        role: "user",
        isVerified: false,
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
    };
  };

  try {
    const updated = await updateOwnProfile(USER_ID, {
      name: "New Name",
      role: "admin",
      isVerified: true,
    });
    assert.equal(updated.name, "New Name");
    assert.equal(updated.role, "user");
    const setClause = (capturedUpdate as unknown as { $set: Record<string, unknown> }).$set;
    assert.equal(setClause.role, undefined);
    assert.equal(setClause.isVerified, undefined);
  } finally {
    UserModel.findByIdAndUpdate = originalUpdate;
  }
});

test("updateOwnProfile clears the operator rejection reason when farmName changes", async () => {
  const originalFindById = UserModel.findById;
  const originalFindByIdAndUpdate = UserModel.findByIdAndUpdate;
  let capturedUpdate: Record<string, unknown> | null = null;

  (UserModel as unknown as { findById: unknown }).findById = () => ({
    select: () => ({
      lean: async () => ({ farmName: "Old Farm" }),
    }),
  });
  (UserModel as unknown as { findByIdAndUpdate: unknown }).findByIdAndUpdate = (
    _id: string,
    update: Record<string, unknown>,
  ) => {
    capturedUpdate = update;
    return {
      lean: async () => ({
        _id: new mongoose.Types.ObjectId(USER_ID),
        name: "Buyer",
        email: "buyer@example.com",
        image: null,
        phone: null,
        district: null,
        address: null,
        farmName: "New Farm",
        role: "user",
        isVerified: false,
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
    };
  };

  try {
    const updated = await updateOwnProfile(USER_ID, { farmName: "New Farm" });
    assert.equal(updated.name, "Buyer");
    assert.equal(updated.operatorRejectionReason, null);
    const setClause = (capturedUpdate as unknown as { $set: Record<string, unknown> }).$set;
    assert.equal(setClause.operatorRejectionReason, null);
  } finally {
    UserModel.findById = originalFindById;
    UserModel.findByIdAndUpdate = originalFindByIdAndUpdate;
  }
});

test("updateOwnProfile keeps the operator rejection reason when farmName is unchanged", async () => {
  const originalFindById = UserModel.findById;
  const originalFindByIdAndUpdate = UserModel.findByIdAndUpdate;
  let capturedUpdate: Record<string, unknown> | null = null;

  (UserModel as unknown as { findById: unknown }).findById = () => ({
    select: () => ({
      lean: async () => ({ farmName: "Old Farm" }),
    }),
  });
  (UserModel as unknown as { findByIdAndUpdate: unknown }).findByIdAndUpdate = (
    _id: string,
    update: Record<string, unknown>,
  ) => {
    capturedUpdate = update;
    return {
      lean: async () => ({
        _id: new mongoose.Types.ObjectId(USER_ID),
        name: "Buyer",
        email: "buyer@example.com",
        image: null,
        phone: null,
        district: null,
        address: null,
        farmName: "Old Farm",
        role: "user",
        isVerified: false,
        operatorRejectionReason: "Group is not eligible for operator access",
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
    };
  };

  try {
    const updated = await updateOwnProfile(USER_ID, {
      farmName: "Old Farm",
      address: "House 1, Road 2",
    });
    assert.equal(updated.operatorRejectionReason, "Group is not eligible for operator access");
    const setClause = (capturedUpdate as unknown as { $set: Record<string, unknown> }).$set;
    assert.equal(setClause.operatorRejectionReason, undefined);
  } finally {
    UserModel.findById = originalFindById;
    UserModel.findByIdAndUpdate = originalFindByIdAndUpdate;
  }
});

interface FakeQueueOrder {
  _id: mongoose.Types.ObjectId;
  quantityKg: number;
  createdAt: Date;
  status: string;
  preorderState?: string;
  allocatedAt?: Date | null;
  allocationExpiresAt?: Date | null;
}

function queuedOrder(id: string, quantityKg: number, minutesAgo: number): FakeQueueOrder {
  return {
    _id: new mongoose.Types.ObjectId(id),
    quantityKg,
    createdAt: new Date(Date.now() - minutesAgo * 60000),
    status: "pending",
    preorderState: "queued",
  };
}

function allocatedOrder(id: string, quantityKg: number, minutesAgo: number): FakeQueueOrder {
  return {
    _id: new mongoose.Types.ObjectId(id),
    quantityKg,
    createdAt: new Date(Date.now() - minutesAgo * 60000),
    status: "pending",
    preorderState: "allocated",
    allocatedAt: new Date(Date.now() - 60000),
    allocationExpiresAt: new Date(Date.now() + 3600000),
  };
}

/**
 * Minimal in-memory model of a batch's stock and preorder queue, honouring
 * the same conditional guards the service uses (availableKg >= quantity and
 * compare-and-swap on the order's queue state).
 */
function stubPreorderWorld(initialStock: number, orders: FakeQueueOrder[]) {
  const state = { availableKg: initialStock, orders };
  const lostClaims = new Set<string>();
  const originals = {
    orderFindOne: OrderModel.findOne,
    orderFindOneAndUpdate: OrderModel.findOneAndUpdate,
    orderDistinct: OrderModel.distinct,
    batchFindOneAndUpdate: BatchModel.findOneAndUpdate,
    batchUpdateOne: BatchModel.updateOne,
  };

  (OrderModel as unknown as { distinct: unknown }).distinct = async (
    _field: unknown,
    filter: { status?: string; preorderState?: string; allocationExpiresAt?: { $lte: Date } },
  ) => {
    const hasOverdue = state.orders.some(
      (order) =>
        order.status === filter.status &&
        order.preorderState === filter.preorderState &&
        order.allocationExpiresAt &&
        filter.allocationExpiresAt &&
        order.allocationExpiresAt.getTime() <= filter.allocationExpiresAt.$lte.getTime(),
    );
    return hasOverdue ? [new mongoose.Types.ObjectId(BATCH_ID)] : [];
  };

  (OrderModel as unknown as { findOne: unknown }).findOne = (
    filter: {
      status?: string;
      preorderState?: string;
      allocationExpiresAt?: { $lte: Date };
    },
  ) => {
    const match = state.orders
      .filter((order) => order.status === filter.status && order.preorderState === filter.preorderState)
      .filter((order) =>
        filter.allocationExpiresAt
          ? Boolean(
              order.allocationExpiresAt &&
                order.allocationExpiresAt.getTime() <= filter.allocationExpiresAt.$lte.getTime(),
            )
          : true,
      )
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())[0];
    return stubChain(match ?? null);
  };
  (BatchModel as unknown as { findOneAndUpdate: unknown }).findOneAndUpdate = (
    filter: { availableKg?: { $gte: number } },
    update: { $inc: { availableKg: number } },
  ) => {
    const minimum = filter.availableKg?.$gte ?? 0;
    if (state.availableKg < minimum) {
      return { lean: async () => null };
    }
    state.availableKg += update.$inc.availableKg;
    return { lean: async () => ({ availableKg: state.availableKg }) };
  };
  (BatchModel as unknown as { updateOne: unknown }).updateOne = async (
    _filter: unknown,
    update: { $inc: { availableKg: number } },
  ) => {
    state.availableKg += update.$inc.availableKg;
    return {};
  };
  (OrderModel as unknown as { findOneAndUpdate: unknown }).findOneAndUpdate = (
    filter: { _id: mongoose.Types.ObjectId; status?: string; preorderState?: string },
    update: { $set: Record<string, unknown> },
  ) => ({
    lean: async () => {
      const order = state.orders.find((entry) => entry._id.equals(filter._id));
      if (!order || order.status !== filter.status || order.preorderState !== filter.preorderState) {
        return null;
      }
      if (lostClaims.has(String(order._id))) {
        lostClaims.delete(String(order._id));
        // Another runner won this claim.
        order.preorderState = "allocated";
        return null;
      }
      Object.assign(order, update.$set);
      return order;
    },
  });

  return {
    state,
    loseNextClaimFor(orderId: string) {
      lostClaims.add(orderId);
    },
    restore() {
      OrderModel.findOne = originals.orderFindOne;
      OrderModel.findOneAndUpdate = originals.orderFindOneAndUpdate;
      OrderModel.distinct = originals.orderDistinct;
      BatchModel.findOneAndUpdate = originals.batchFindOneAndUpdate;
      BatchModel.updateOne = originals.batchUpdateOne;
    },
  };
}

const QUEUE_ID_1 = "507f1f77bcf86cd799439101";
const QUEUE_ID_2 = "507f1f77bcf86cd799439102";
const QUEUE_ID_3 = "507f1f77bcf86cd799439103";

test("preorder allocation serves the FIFO queue with full quantities only", async () => {
  const world = stubPreorderWorld(100, [
    queuedOrder(QUEUE_ID_1, 60, 3),
    queuedOrder(QUEUE_ID_2, 30, 2),
    queuedOrder(QUEUE_ID_3, 20, 1),
  ]);
  try {
    const summary = await processPreorderAllocations(BATCH_ID);
    assert.deepEqual(summary.allocated, [QUEUE_ID_1, QUEUE_ID_2]);
    assert.equal(summary.released, 0);
    assert.equal(world.state.availableKg, 10);
    assert.equal(world.state.orders[0].preorderState, "allocated");
    assert.equal(world.state.orders[1].preorderState, "allocated");
    // The oldest uncovered order blocks younger ones; no partial allocation.
    assert.equal(world.state.orders[2].preorderState, "queued");
    assert.ok(world.state.orders[0].allocationExpiresAt instanceof Date);
    assert.ok(world.state.orders[0].allocatedAt instanceof Date);

    // Rerunning the pass (e.g. stock edit and stock arrival together) never
    // re-allocates the same stock.
    const repeat = await processPreorderAllocations(BATCH_ID);
    assert.deepEqual(repeat.allocated, []);
    assert.equal(world.state.availableKg, 10);
  } finally {
    world.restore();
  }
});

test("preorder allocation stops at the oldest order when stock is insufficient", async () => {
  const world = stubPreorderWorld(50, [
    queuedOrder(QUEUE_ID_1, 60, 2),
    queuedOrder(QUEUE_ID_2, 20, 1),
  ]);
  try {
    const summary = await processPreorderAllocations(BATCH_ID);
    assert.deepEqual(summary.allocated, []);
    assert.equal(world.state.availableKg, 50);
    assert.equal(world.state.orders[0].preorderState, "queued");
    assert.equal(world.state.orders[1].preorderState, "queued");
  } finally {
    world.restore();
  }
});

test("a lost allocation claim returns the reservation and continues with the next preorder", async () => {
  const world = stubPreorderWorld(100, [
    queuedOrder(QUEUE_ID_1, 60, 2),
    queuedOrder(QUEUE_ID_2, 30, 1),
  ]);
  world.loseNextClaimFor(QUEUE_ID_1);
  try {
    const summary = await processPreorderAllocations(BATCH_ID);
    assert.deepEqual(summary.allocated, [QUEUE_ID_2]);
    // 100 - 60 (lost, returned) - 30 = 70, and stock never went negative.
    assert.equal(world.state.availableKg, 70);
    assert.equal(world.state.orders[1].preorderState, "allocated");
  } finally {
    world.restore();
  }
});

test("expired allocations are released and the stock is offered to the next preorder", async () => {
  const expired = allocatedOrder(QUEUE_ID_1, 40, 5);
  expired.allocationExpiresAt = new Date(Date.now() - 60000);
  const world = stubPreorderWorld(0, [expired, queuedOrder(QUEUE_ID_2, 20, 1)]);
  try {
    const summary = await processPreorderAllocations(BATCH_ID);
    assert.equal(summary.released, 1);
    assert.deepEqual(summary.allocated, [QUEUE_ID_2]);
    assert.equal(world.state.orders[0].status, "cancelled");
    assert.equal(world.state.orders[0].preorderState, "expired");
    // 40 kg released, 20 kg re-allocated to the next preorder.
    assert.equal(world.state.availableKg, 20);
  } finally {
    world.restore();
  }
});

test("legacy and ineligible orders are never allocated", async () => {
  const world = stubPreorderWorld(100, [
    // Legacy preorder without queue state.
    {
      _id: new mongoose.Types.ObjectId(QUEUE_ID_1),
      quantityKg: 60,
      createdAt: new Date(),
      status: "pending",
    },
    // Cancelled order that still carries a queued state.
    {
      ...queuedOrder(QUEUE_ID_2, 30, 1),
      status: "cancelled",
    },
  ]);
  try {
    const summary = await processPreorderAllocations(BATCH_ID);
    assert.deepEqual(summary.allocated, []);
    assert.equal(world.state.availableKg, 100);
  } finally {
    world.restore();
  }
});

test("expiry sweep releases exactly at the deadline and after it", async () => {
  const now = new Date("2026-12-23T10:00:00Z");
  for (const expiresAt of [new Date(now), new Date(now.getTime() - 60000)]) {
    const allocated = allocatedOrder(QUEUE_ID_1, 40, 5);
    allocated.allocationExpiresAt = expiresAt;
    const world = stubPreorderWorld(0, [allocated]);
    try {
      const summary = await processExpiredPreorderAllocations(now);
      assert.equal(summary.released, 1);
      assert.equal(world.state.availableKg, 40);
      assert.equal(world.state.orders[0].preorderState, "expired");
    } finally {
      world.restore();
    }
  }
});

test("expiry sweep leaves allocations inside their window untouched", async () => {
  const now = new Date("2026-12-23T10:00:00Z");
  const allocated = allocatedOrder(QUEUE_ID_1, 40, 5);
  allocated.allocationExpiresAt = new Date(now.getTime() + 1000);
  const world = stubPreorderWorld(0, [allocated]);
  try {
    const summary = await processExpiredPreorderAllocations(now);
    assert.equal(summary.batches, 0);
    assert.equal(summary.released, 0);
    assert.equal(world.state.availableKg, 0);
  } finally {
    world.restore();
  }
});

test("repeated expiry sweeps (restart safety) release stock exactly once", async () => {
  const now = new Date("2026-12-23T10:00:00Z");
  const allocated = allocatedOrder(QUEUE_ID_1, 40, 5);
  allocated.allocationExpiresAt = new Date(now.getTime() - 1000);
  const world = stubPreorderWorld(0, [allocated]);
  try {
    const first = await processExpiredPreorderAllocations(now);
    assert.equal(first.released, 1);
    assert.equal(world.state.availableKg, 40);

    // Simulated restart / next tick: nothing left to release, stock unchanged.
    const second = await processExpiredPreorderAllocations(now);
    assert.equal(second.batches, 0);
    assert.equal(second.released, 0);
    assert.equal(world.state.availableKg, 40);
  } finally {
    world.restore();
  }
});

test("multiple expired allocations are released once each and reallocated FIFO", async () => {
  const now = new Date("2026-12-23T10:00:00Z");
  const first = allocatedOrder(QUEUE_ID_1, 30, 5);
  first.allocationExpiresAt = new Date(now.getTime() - 5000);
  const second = allocatedOrder(QUEUE_ID_2, 20, 4);
  second.allocationExpiresAt = new Date(now.getTime() - 4000);
  const world = stubPreorderWorld(0, [first, second, queuedOrder(QUEUE_ID_3, 10, 1)]);
  try {
    const summary = await processExpiredPreorderAllocations(now);
    assert.equal(summary.released, 2);
    assert.deepEqual(summary.allocated, [QUEUE_ID_3]);
    // 30 + 20 released, 10 re-allocated to the next FIFO preorder.
    assert.equal(world.state.availableKg, 40);
    assert.equal(world.state.orders[0].preorderState, "expired");
    assert.equal(world.state.orders[1].preorderState, "expired");
    assert.equal(world.state.orders[2].preorderState, "allocated");
  } finally {
    world.restore();
  }
});

test("expiry sweep never touches paid or legacy orders", async () => {
  const now = new Date("2026-12-23T10:00:00Z");
  const paid = {
    ...allocatedOrder(QUEUE_ID_1, 30, 5),
    status: "paid",
    preorderState: "fulfilled",
    allocationExpiresAt: null,
  };
  const legacy = {
    _id: new mongoose.Types.ObjectId(QUEUE_ID_2),
    quantityKg: 20,
    createdAt: new Date(),
    status: "pending",
  };
  const expired = allocatedOrder(QUEUE_ID_3, 10, 3);
  expired.allocationExpiresAt = new Date(now.getTime() - 1000);
  const world = stubPreorderWorld(0, [paid, legacy, expired]);
  try {
    const summary = await processExpiredPreorderAllocations(now);
    assert.equal(summary.released, 1);
    assert.equal(world.state.availableKg, 10);
    assert.equal(world.state.orders[0].status, "paid");
    assert.equal(world.state.orders[1].preorderState, undefined);
  } finally {
    world.restore();
  }
});

function fakeCronRequest(authorization?: string) {
  return {
    get: (name: string) => (name.toLowerCase() === "authorization" ? authorization : undefined),
  } as never;
}

function fakeCronResponse() {
  const captured: { statusCode?: number; body?: unknown } = {};
  const res = {
    status(code: number) {
      captured.statusCode = code;
      return res;
    },
    json(body: unknown) {
      captured.body = body;
      return res;
    },
  } as never;
  return { res, captured };
}

test("preorder expiry cron is rejected without the configured secret", async () => {
  const calls: number[] = [];
  const handler = createPreorderExpiryCronHandler({
    secret: "test-cron-secret",
    process: async () => {
      calls.push(1);
      return { batches: 0, released: 0, allocated: [] };
    },
  });

  for (const authorization of [undefined, "Bearer wrong-secret", "test-cron-secret"]) {
    const { res, captured } = fakeCronResponse();
    await handler(fakeCronRequest(authorization), res, (error?: unknown) => {
      if (error) throw error;
    });
    assert.equal(captured.statusCode, 401);
  }
  assert.equal(calls.length, 0);
});

test("preorder expiry cron is disabled when no secret is configured", async () => {
  let called = false;
  const handler = createPreorderExpiryCronHandler({
    secret: "",
    process: async () => {
      called = true;
      return { batches: 0, released: 0, allocated: [] };
    },
  });
  const { res, captured } = fakeCronResponse();
  await handler(fakeCronRequest("Bearer anything"), res, (error?: unknown) => {
    if (error) throw error;
  });
  assert.equal(captured.statusCode, 503);
  assert.equal(called, false);
});

test("authorized cron releases an expired allocation exactly once across repeated runs", async () => {
  const now = new Date("2026-12-23T10:00:00Z");
  const expired = allocatedOrder(QUEUE_ID_1, 40, 5);
  expired.allocationExpiresAt = new Date(now.getTime() - 1000);
  const world = stubPreorderWorld(0, [expired]);
  const handler = createPreorderExpiryCronHandler({
    secret: "test-cron-secret",
    process: () => processExpiredPreorderAllocations(now),
  });

  try {
    const first = fakeCronResponse();
    await handler(fakeCronRequest("Bearer test-cron-secret"), first.res, (error?: unknown) => {
      if (error) throw error;
    });
    assert.equal(first.captured.statusCode, 200);
    assert.equal((first.captured.body as { data: { released: number } }).data.released, 1);
    assert.equal(world.state.availableKg, 40);

    // Repeated cron execution (or a restart) never releases the same allocation twice.
    const second = fakeCronResponse();
    await handler(fakeCronRequest("Bearer test-cron-secret"), second.res, (error?: unknown) => {
      if (error) throw error;
    });
    assert.equal(second.captured.statusCode, 200);
    assert.equal((second.captured.body as { data: { released: number } }).data.released, 0);
    assert.equal(world.state.availableKg, 40);
  } finally {
    world.restore();
  }
});
