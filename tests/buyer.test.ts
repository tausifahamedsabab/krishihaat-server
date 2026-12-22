import assert from "node:assert/strict";
import { test } from "node:test";

import mongoose from "mongoose";

import { BatchModel } from "../src/modules/batches/batch.model.js";
import { OrderModel } from "../src/modules/orders/order.model.js";
import { PaymentModel } from "../src/modules/payments/payment.model.js";
import {
  calculateOrderAmounts,
  createBuyerOrder,
  getBuyerOrderById,
  getBuyerOrderStats,
  listBuyerOrders,
  parseBuyerOrderInput,
  serializeOrder,
  validateBatchForOrder,
  validateOrderQuantity,
} from "../src/modules/orders/order.service.js";
import { listBuyerPayments } from "../src/modules/payments/payment.service.js";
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
    status: "Open",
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

test("validateBatchForOrder rejects closed and expired batches", () => {
  assert.throws(() => validateBatchForOrder(fakeBatch({ status: "Dispatched" }) as never), /not open/);
  assert.throws(() => validateBatchForOrder(fakeBatch({ status: "Cancelled" }) as never), /not open/);
  assert.throws(() => validateBatchForOrder(fakeBatch({ status: "Delivered" }) as never), /not open/);
  assert.throws(
    () => validateBatchForOrder(fakeBatch({ harvestDate: new Date(Date.now() - 86400000) }) as never),
    /already passed/,
  );
  assert.throws(() => validateBatchForOrder(null), /not found/);
});

test("createBuyerOrder creates a pending-payment order without touching batch stock", async () => {
  const originalFindById = BatchModel.findById;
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
  (OrderModel as unknown as { create: unknown }).create = async (doc: Record<string, unknown>) => {
    captured = doc;
    return {
      toObject: () => ({
        _id: new mongoose.Types.ObjectId(),
        ...doc,
        user: new mongoose.Types.ObjectId(USER_ID),
        batch: new mongoose.Types.ObjectId(BATCH_ID),
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
    };
  };

  try {
    const order = await createBuyerOrder(USER_ID, validInput);
    assert.equal(order.status, "pending_payment");
    assert.equal(order.totalAmount, 1260);
    assert.equal(order.unitPricePerKg, 120);
    assert.equal((captured as unknown as Record<string, unknown> | null)?.status, "pending_payment");
    assert.equal(batchUpdateCalled, false);
  } finally {
    BatchModel.findById = originalFindById;
    OrderModel.create = originalCreate;
    delete (BatchModel as unknown as { findByIdAndUpdate?: unknown }).findByIdAndUpdate;
  }
});

function stubOrderCreation(batchOverrides: Record<string, unknown>) {
  const originalFindById = BatchModel.findById;
  const originalCreate = OrderModel.create;
  let captured: Record<string, unknown> | null = null;

  (BatchModel as unknown as { findById: unknown }).findById = () => ({
    lean: async () => fakeBatch(batchOverrides),
  });
  (OrderModel as unknown as { create: unknown }).create = async (doc: Record<string, unknown>) => {
    captured = doc;
    return {
      toObject: () => ({
        _id: new mongoose.Types.ObjectId(),
        ...doc,
        user: new mongoose.Types.ObjectId(USER_ID),
        batch: new mongoose.Types.ObjectId(BATCH_ID),
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
    };
  };

  return {
    captured: () => captured,
    restore() {
      BatchModel.findById = originalFindById;
      OrderModel.create = originalCreate;
    },
  };
}

test("createBuyerOrder marks a ready batch order as normal", async () => {
  const flow = stubOrderCreation({ listingType: "ready", harvestDate: new Date() });
  try {
    const order = await createBuyerOrder(USER_ID, validInput);
    assert.equal(order.orderType, "normal");
    assert.equal(flow.captured()?.orderType, "normal");
  } finally {
    flow.restore();
  }
});

test("createBuyerOrder marks an upcoming batch order as preorder", async () => {
  const flow = stubOrderCreation({ listingType: "upcoming" });
  try {
    const order = await createBuyerOrder(USER_ID, validInput);
    assert.equal(order.orderType, "preorder");
    assert.equal(flow.captured()?.orderType, "preorder");
  } finally {
    flow.restore();
  }
});

test("createBuyerOrder treats a legacy batch without listingType as a preorder", async () => {
  const flow = stubOrderCreation({});
  try {
    const order = await createBuyerOrder(USER_ID, validInput);
    assert.equal(order.orderType, "preorder");
    assert.equal(flow.captured()?.orderType, "preorder");
  } finally {
    flow.restore();
  }
});

test("client-supplied orderType is ignored and cannot override the batch classification", async () => {
  // Upcoming batch + a client asking for a normal order.
  let flow = stubOrderCreation({ listingType: "upcoming" });
  try {
    const input = parseBuyerOrderInput({ ...validInput, orderType: "normal" });
    assert.equal("orderType" in input, false);
    const order = await createBuyerOrder(USER_ID, input);
    assert.equal(order.orderType, "preorder");
  } finally {
    flow.restore();
  }

  // Ready batch + a client asking for a preorder.
  flow = stubOrderCreation({ listingType: "ready", harvestDate: new Date() });
  try {
    const input = parseBuyerOrderInput({ ...validInput, orderType: "preorder" });
    const order = await createBuyerOrder(USER_ID, input);
    assert.equal(order.orderType, "normal");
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
      status: "Open",
      listingType: "upcoming", // batch reclassified after the order was placed
    },
    quantityKg: 10,
    unitPricePerKg: 120,
    deliveryCharge: 60,
    totalAmount: 1260,
    status: "pending_payment",
    orderType: "normal", // snapshot taken while the batch was ready
    delivery: { fullName: "Rahim Uddin", phone: "0123456789", district: "Dhaka", address: "House 1" },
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

test("ready batches create Normal Orders with today's or a past harvest date", async () => {
  // Yesterday's harvest date is still orderable for ready stock.
  let flow = stubOrderCreation({ listingType: "ready", harvestDate: new Date(Date.now() - 86400000) });
  try {
    const order = await createBuyerOrder(USER_ID, validInput);
    assert.equal(order.orderType, "normal");
    assert.equal(flow.captured()?.orderType, "normal");
  } finally {
    flow.restore();
  }

  // Harvest date today counts as ready too.
  flow = stubOrderCreation({ listingType: "ready", harvestDate: new Date() });
  try {
    const order = await createBuyerOrder(USER_ID, validInput);
    assert.equal(order.orderType, "normal");
  } finally {
    flow.restore();
  }
});

test("upcoming batches reject ordering on or after the harvest day", () => {
  assert.throws(
    () => validateBatchForOrder(fakeBatch({ listingType: "upcoming", harvestDate: new Date() }) as never),
    /strictly in the future/,
  );
  assert.throws(
    () => validateBatchForOrder(fakeBatch({ listingType: "upcoming", harvestDate: new Date(Date.now() - 86400000) }) as never),
    /already passed/,
  );
  assert.doesNotThrow(() =>
    validateBatchForOrder(fakeBatch({ listingType: "upcoming" }) as never),
  );
});

test("legacy batches without listingType are treated as upcoming for ordering", () => {
  assert.throws(
    () => validateBatchForOrder(fakeBatch({ harvestDate: new Date(Date.now() - 86400000) }) as never),
    /already passed/,
  );
  assert.throws(
    () => validateBatchForOrder(fakeBatch({ harvestDate: new Date() }) as never),
    /strictly in the future/,
  );
  assert.doesNotThrow(() => validateBatchForOrder(fakeBatch() as never));
});

test("ready batches keep the existing Open-status and quantity validations", async () => {
  assert.throws(
    () =>
      validateBatchForOrder(
        fakeBatch({ listingType: "ready", harvestDate: new Date(Date.now() - 86400000), status: "Dispatched" }) as never,
      ),
    /not open/,
  );

  const flow = stubOrderCreation({ listingType: "ready", harvestDate: new Date(Date.now() - 86400000) });
  try {
    await assert.rejects(createBuyerOrder(USER_ID, { ...validInput, quantityKg: 5000 }), /Only 840 kg is available/);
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
    assert.equal(String((capturedFilter as unknown as Record<string, unknown> | null)?.user), USER_ID);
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
