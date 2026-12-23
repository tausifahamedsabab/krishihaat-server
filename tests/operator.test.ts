import assert from "node:assert/strict";
import { test } from "node:test";

import mongoose from "mongoose";

import { CropModel } from "../src/modules/crops/crop.model.js";
import { BatchModel } from "../src/modules/batches/batch.model.js";
import {
  addBatchStock,
  assertBatchTransition,
  createBatchForOperator,
  deleteOwnBatch,
  getOperatorStats,
  getOwnBatch,
  listAdminBatches,
  listBatchOrders,
  parseCreateBatchInput,
  serializeBatch,
  transitionBatchStatus,
  updateOwnBatch,
} from "../src/modules/batches/batch.service.js";
import { OrderModel } from "../src/modules/orders/order.model.js";
import { PaymentModel } from "../src/modules/payments/payment.model.js";
import {
  parseImageDataUrl,
  uploadImageToImgBB,
} from "../src/modules/uploads/image-hosting.service.js";

const OPERATOR_ID = "507f1f77bcf86cd799439011";
const OTHER_OPERATOR_ID = "507f1f77bcf86cd799439012";
const BATCH_ID = "507f1f77bcf86cd799439022";
const CROP_ID = "507f1f77bcf86cd799439033";

function chain(result: unknown) {
  const value: Record<string, unknown> = {};
  for (const method of ["sort", "skip", "limit", "populate", "select"]) {
    value[method] = () => value;
  }
  value.lean = async () => result;
  return value;
}

function fakeBatch(overrides: Record<string, unknown> = {}) {
  return {
    _id: new mongoose.Types.ObjectId(BATCH_ID),
    title: "Rajshahi Himsagar Mango, Early Harvest",
    crop: new mongoose.Types.ObjectId(CROP_ID),
    cropName: "Himsagar Mango",
    category: "Fruit",
    operator: new mongoose.Types.ObjectId(OPERATOR_ID),
    farmName: "Barind Mango Growers",
    farmVerified: true,
    district: "Chapainawabganj",
    harvestDate: new Date(Date.now() + 7 * 86400000),
    pricePerKg: 120,
    deliveryCharge: 60,
    minOrderKg: 5,
    totalKg: 1000,
    availableKg: 800,
    status: "open",
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

const validCreateBody = {
  cropId: CROP_ID,
  title: "Rajshahi Himsagar Mango, Early Harvest",
  district: "Chapainawabganj",
  harvestDate: new Date(Date.now() + 7 * 86400000).toISOString(),
  totalKg: 1000,
  pricePerKg: 120,
  minOrderKg: 5,
  deliveryCharge: 60,
  listingType: "upcoming",
};

test("parseCreateBatchInput validates quantities, price and harvest date", () => {
  const parsed = parseCreateBatchInput(validCreateBody);
  assert.equal(parsed.totalKg, 1000);
  assert.equal("availableKg" in parsed, false);
  assert.equal(parsed.listingType, "upcoming");

  assert.throws(() => parseCreateBatchInput({ ...validCreateBody, minOrderKg: 2000 }), /cannot exceed/);
  assert.throws(() => parseCreateBatchInput({ ...validCreateBody, pricePerKg: 0 }), /positive/);
  assert.throws(() => parseCreateBatchInput({ ...validCreateBody, totalKg: 10.5 }), /whole number/);
  assert.throws(
    () => parseCreateBatchInput({ ...validCreateBody, harvestDate: "2020-01-01" }),
    /strictly in the future/,
  );
});

test("createBatchForOperator rejects missing/inactive crops and sets server-owned fields", async () => {
  const originalCropFind = CropModel.findById;
  const originalCreate = BatchModel.create;
  let capturedDoc: Record<string, unknown> | null = null;

  (CropModel as unknown as { findById: unknown }).findById = () => ({
    lean: async () => ({ _id: new mongoose.Types.ObjectId(CROP_ID), name: "Himsagar Mango", category: "Fruit", isActive: false }),
  });
  (BatchModel as unknown as { create: unknown }).create = async (doc: Record<string, unknown>) => {
    capturedDoc = doc;
    return { toObject: () => ({ _id: new mongoose.Types.ObjectId(BATCH_ID), createdAt: new Date(), updatedAt: new Date(), ...doc }) };
  };

  try {
    const input = parseCreateBatchInput(validCreateBody);
    const operator = { id: OPERATOR_ID, farmName: "Barind Mango Growers", name: "Operator", email: "operator@example.com" };

    await assert.rejects(createBatchForOperator(operator, input), /inactive/);

    (CropModel as unknown as { findById: unknown }).findById = () => ({
      lean: async () => ({ _id: new mongoose.Types.ObjectId(CROP_ID), name: "Himsagar Mango", category: "Fruit", isActive: true }),
    });

    const created = await createBatchForOperator(operator, input);
    assert.equal(created.status, "open");
    assert.equal(created.availableKg, 1000);
    assert.equal(String((capturedDoc as unknown as Record<string, unknown> | null)?.operator), OPERATOR_ID);
    assert.equal((capturedDoc as unknown as Record<string, unknown> | null)?.availableKg, 1000);
  } finally {
    CropModel.findById = originalCropFind;
    BatchModel.create = originalCreate;
  }
});

test("getOwnBatch scopes lookup to the requesting operator", async () => {
  const originalFindOne = BatchModel.findOne;
  let capturedFilter: Record<string, unknown> | null = null;

  (BatchModel as unknown as { findOne: unknown }).findOne = (filter: Record<string, unknown>) => {
    capturedFilter = filter;
    return chain(null);
  };

  try {
    const result = await getOwnBatch(OPERATOR_ID, BATCH_ID);
    assert.equal(result, null);
    assert.equal(String((capturedFilter as unknown as Record<string, unknown> | null)?.operator), OPERATOR_ID);
  } finally {
    BatchModel.findOne = originalFindOne;
  }
});

test("updateOwnBatch rejects reducing totalKg below sold quantity and editing closed batches", async () => {
  const originalFindOne = BatchModel.findOne;
  const originalFindOneAndUpdate = BatchModel.findOneAndUpdate;

  (BatchModel as unknown as { findOne: unknown }).findOne = () => chain(fakeBatch());
  (BatchModel as unknown as { findOneAndUpdate: unknown }).findOneAndUpdate = () => {
    throw new Error("update must not be called for invalid totals");
  };

  try {
    await assert.rejects(updateOwnBatch(OPERATOR_ID, BATCH_ID, { totalKg: 100 }), /already sold/);

    (BatchModel as unknown as { findOne: unknown }).findOne = () =>
      chain(fakeBatch({ status: "dispatched" }));
    await assert.rejects(updateOwnBatch(OPERATOR_ID, BATCH_ID, { title: "New title" }), /Only open batches/);
  } finally {
    BatchModel.findOne = originalFindOne;
    BatchModel.findOneAndUpdate = originalFindOneAndUpdate;
  }
});

test("deleteOwnBatch is blocked by pending/paid orders", async () => {
  const originalFindOne = BatchModel.findOne;
  const originalExists = OrderModel.exists;

  (BatchModel as unknown as { findOne: unknown }).findOne = () => chain(fakeBatch());
  (OrderModel as unknown as { exists: unknown }).exists = async () => ({ _id: "order-1" });

  try {
    await assert.rejects(deleteOwnBatch(OPERATOR_ID, BATCH_ID), /cannot be deleted/);
  } finally {
    BatchModel.findOne = originalFindOne;
    OrderModel.exists = originalExists;
  }
});

test("batch state machine allows only Open→Dispatched→Delivered and Open→Cancelled", () => {
  assertBatchTransition("open", "dispatched");
  assertBatchTransition("dispatched", "delivered");
  assertBatchTransition("open", "cancelled");
  assert.throws(() => assertBatchTransition("open", "delivered"), /cannot move/);
  assert.throws(() => assertBatchTransition("delivered", "open"), /cannot move/);
  assert.throws(() => assertBatchTransition("cancelled", "open"), /cannot move/);
});

test("cancelling a batch cancels pending orders and marks confirmed orders refund_pending", async () => {
  const originalFindOne = BatchModel.findOne;
  const originalFindOneAndUpdate = BatchModel.findOneAndUpdate;
  const originalOrderFind = OrderModel.find;
  const originalOrderUpdateMany = OrderModel.updateMany;
  const orderUpdates: unknown[] = [];

  (BatchModel as unknown as { findOne: unknown }).findOne = () => ({
    lean: async () => fakeBatch({ status: "open" }),
  });
  (BatchModel as unknown as { findOneAndUpdate: unknown }).findOneAndUpdate = () =>
    chain(fakeBatch({ status: "cancelled" }));
  (OrderModel as unknown as { find: unknown }).find = () =>
    chain([{ _id: new mongoose.Types.ObjectId("507f1f77bcf86cd799439044") }]);
  (OrderModel as unknown as { updateMany: unknown }).updateMany = async (
    filter: unknown,
    update: unknown,
  ) => {
    orderUpdates.push({ filter, update });
    return { modifiedCount: 1 };
  };

  try {
    const result = await transitionBatchStatus(BATCH_ID, "cancelled", OPERATOR_ID);
    assert.equal(result.status, "cancelled");
    assert.equal(orderUpdates.length, 2);
    // The VALID payment record is kept; the order carries the refund state.
    assert.match(JSON.stringify(orderUpdates), /refund_pending/);
  } finally {
    BatchModel.findOne = originalFindOne;
    BatchModel.findOneAndUpdate = originalFindOneAndUpdate;
    OrderModel.find = originalOrderFind;
    OrderModel.updateMany = originalOrderUpdateMany;
  }
});

test("listBatchOrders only exposes buyers of the operator's own batch", async () => {
  const originalFindOne = BatchModel.findOne;
  const originalFind = OrderModel.find;
  const originalCount = OrderModel.countDocuments;
  const originalAggregate = OrderModel.aggregate;
  const originalPaymentFind = PaymentModel.find;

  (BatchModel as unknown as { findOne: unknown }).findOne = () => chain(fakeBatch());
  (OrderModel as unknown as { countDocuments: unknown }).countDocuments = async () => 1;
  (OrderModel as unknown as { find: unknown }).find = () =>
    chain([
      {
        _id: new mongoose.Types.ObjectId("507f1f77bcf86cd799439055"),
        user: {
          _id: new mongoose.Types.ObjectId("507f1f77bcf86cd799439066"),
          name: "Buyer One",
          email: "buyer@example.com",
          phone: "0123456789",
        },
        quantityKg: 10,
        unitPricePerKg: 120,
        deliveryCharge: 60,
        totalAmount: 1260,
        status: "pending",
        delivery: { fullName: "Buyer One", phone: "0123456789", district: "Dhaka", address: "House 1" },
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);
  (OrderModel as unknown as { aggregate: unknown }).aggregate = async () => [
    { totalOrders: 1, totalQuantityKg: 10, pendingOrders: 1, paidOrders: 0, paidRevenue: 0 },
  ];
  (PaymentModel as unknown as { find: unknown }).find = () => chain([]);

  try {
    const result = await listBatchOrders(OPERATOR_ID, BATCH_ID, { page: 1, limit: 10 });
    assert.equal(result.data.length, 1);
    assert.equal(result.data[0]?.buyer.email, "buyer@example.com");
    assert.equal(result.summary.totalOrders, 1);

    (BatchModel as unknown as { findOne: unknown }).findOne = () => chain(null);
    await assert.rejects(listBatchOrders(OTHER_OPERATOR_ID, BATCH_ID, { page: 1, limit: 10 }), /not found/);
  } finally {
    BatchModel.findOne = originalFindOne;
    OrderModel.find = originalFind;
    OrderModel.countDocuments = originalCount;
    OrderModel.aggregate = originalAggregate;
    PaymentModel.find = originalPaymentFind;
  }
});

test("listBatchOrders exposes stored order type and preorder allocation state", async () => {
  const originalFindOne = BatchModel.findOne;
  const originalFind = OrderModel.find;
  const originalCount = OrderModel.countDocuments;
  const originalAggregate = OrderModel.aggregate;
  const originalPaymentFind = PaymentModel.find;
  const allocatedAt = new Date("2026-12-23T09:00:00Z");
  const allocationExpiresAt = new Date("2026-12-24T09:00:00Z");

  // The batch has 800 kg available: if the response derived allocation state
  // from current stock, queued/expired orders would look different.
  (BatchModel as unknown as { findOne: unknown }).findOne = () => chain(fakeBatch());
  (OrderModel as unknown as { countDocuments: unknown }).countDocuments = async () => 5;
  (OrderModel as unknown as { find: unknown }).find = () =>
    chain([
      {
        _id: new mongoose.Types.ObjectId("507f1f77bcf86cd799439055"),
        user: new mongoose.Types.ObjectId("507f1f77bcf86cd799439066"),
        quantityKg: 10,
        unitPricePerKg: 120,
        deliveryCharge: 60,
        totalAmount: 1260,
        status: "paid",
        orderType: "normal",
        delivery: { fullName: "Buyer One", phone: "0123456789", district: "Dhaka", address: "House 1" },
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        _id: new mongoose.Types.ObjectId("507f1f77bcf86cd799439067"),
        user: new mongoose.Types.ObjectId("507f1f77bcf86cd799439066"),
        quantityKg: 5,
        unitPricePerKg: 120,
        deliveryCharge: 60,
        totalAmount: 660,
        status: "pending",
        orderType: "preorder",
        preorderState: "queued",
        delivery: { fullName: "Buyer Two", phone: "0123456789", district: "Dhaka", address: "House 2" },
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        _id: new mongoose.Types.ObjectId("507f1f77bcf86cd799439068"),
        user: new mongoose.Types.ObjectId("507f1f77bcf86cd799439066"),
        quantityKg: 5,
        unitPricePerKg: 120,
        deliveryCharge: 60,
        totalAmount: 660,
        status: "pending",
        orderType: "preorder",
        preorderState: "allocated",
        allocatedAt,
        allocationExpiresAt,
        delivery: { fullName: "Buyer Three", phone: "0123456789", district: "Dhaka", address: "House 3" },
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        _id: new mongoose.Types.ObjectId("507f1f77bcf86cd799439069"),
        user: new mongoose.Types.ObjectId("507f1f77bcf86cd799439066"),
        quantityKg: 5,
        unitPricePerKg: 120,
        deliveryCharge: 60,
        totalAmount: 660,
        status: "cancelled",
        orderType: "preorder",
        preorderState: "expired",
        delivery: { fullName: "Buyer Four", phone: "0123456789", district: "Dhaka", address: "House 4" },
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        _id: new mongoose.Types.ObjectId("507f1f77bcf86cd799439056"),
        user: new mongoose.Types.ObjectId("507f1f77bcf86cd799439066"),
        quantityKg: 5,
        unitPricePerKg: 120,
        deliveryCharge: 60,
        totalAmount: 660,
        status: "paid",
        // Legacy order: no orderType or preorderState stored.
        delivery: { fullName: "Buyer Five", phone: "0123456789", district: "Dhaka", address: "House 5" },
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);
  (OrderModel as unknown as { aggregate: unknown }).aggregate = async () => [];
  (PaymentModel as unknown as { find: unknown }).find = () => chain([]);

  try {
    const result = await listBatchOrders(OPERATOR_ID, BATCH_ID, { page: 1, limit: 10 });
    assert.equal(result.data[0]?.orderType, "normal");
    assert.equal(result.data[0]?.preorderState, null);
    assert.equal(result.data[0]?.allocatedAt, null);
    assert.equal(result.data[0]?.allocationExpiresAt, null);
    // Stored states are returned as-is, never derived from the 800 kg stock.
    assert.equal(result.data[1]?.preorderState, "queued");
    assert.equal(result.data[2]?.preorderState, "allocated");
    assert.equal(result.data[2]?.allocatedAt, allocatedAt);
    assert.equal(result.data[2]?.allocationExpiresAt, allocationExpiresAt);
    assert.equal(result.data[3]?.preorderState, "expired");
    // Legacy orders keep the preorder fallback and no queue state.
    assert.equal(result.data[4]?.orderType, "preorder");
    assert.equal(result.data[4]?.preorderState, null);
  } finally {
    BatchModel.findOne = originalFindOne;
    OrderModel.find = originalFind;
    OrderModel.countDocuments = originalCount;
    OrderModel.aggregate = originalAggregate;
    PaymentModel.find = originalPaymentFind;
  }
});

test("dispatching and delivering a batch moves its confirmed orders along", async () => {
  const originalFindOne = BatchModel.findOne;
  const originalFindOneAndUpdate = BatchModel.findOneAndUpdate;
  const originalOrderUpdateMany = OrderModel.updateMany;
  const updates: { filter: Record<string, unknown>; update: Record<string, unknown> }[] = [];

  (BatchModel as unknown as { findOne: unknown }).findOne = () => ({
    lean: async () => fakeBatch({ status: "open" }),
  });
  (BatchModel as unknown as { findOneAndUpdate: unknown }).findOneAndUpdate = () =>
    chain(fakeBatch({ status: "dispatched" }));
  (OrderModel as unknown as { updateMany: unknown }).updateMany = async (
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
  ) => {
    updates.push({ filter, update });
    return { modifiedCount: 1 };
  };

  try {
    await transitionBatchStatus(BATCH_ID, "dispatched", OPERATOR_ID);
    assert.equal(String(updates[0].filter.batchId), BATCH_ID);
    assert.equal(updates[0].filter.status, "confirmed");
    assert.deepEqual(updates[0].update, { $set: { status: "dispatched" } });

    (BatchModel as unknown as { findOne: unknown }).findOne = () => ({
      lean: async () => fakeBatch({ status: "dispatched" }),
    });
    (BatchModel as unknown as { findOneAndUpdate: unknown }).findOneAndUpdate = () =>
      chain(fakeBatch({ status: "delivered" }));

    await transitionBatchStatus(BATCH_ID, "delivered", OPERATOR_ID);
    assert.equal(updates[1].filter.status, "dispatched");
    assert.deepEqual(updates[1].update, { $set: { status: "delivered" } });
  } finally {
    BatchModel.findOne = originalFindOne;
    BatchModel.findOneAndUpdate = originalFindOneAndUpdate;
    OrderModel.updateMany = originalOrderUpdateMany;
  }
});

test("getOperatorStats aggregates batch and order counts", async () => {
  const originalAggregate = BatchModel.aggregate;
  const originalFind = BatchModel.find;
  const originalOrderAggregate = OrderModel.aggregate;

  let batchAggregateCalls = 0;
  (BatchModel as unknown as { aggregate: unknown }).aggregate = async () => {
    batchAggregateCalls += 1;
    return [
      {
        totalBatches: 3,
        openBatches: 1,
        soldOutBatches: 1,
        dispatchedBatches: 1,
        deliveredBatches: 0,
        cancelledBatches: 0,
      },
    ];
  };
  (BatchModel as unknown as { find: unknown }).find = () => chain([fakeBatch()]);
  (OrderModel as unknown as { aggregate: unknown }).aggregate = async () => [
    { totalOrders: 5, pendingOrders: 2, paidRevenue: 5000 },
  ];

  try {
    const stats = await getOperatorStats(OPERATOR_ID);
    assert.equal(batchAggregateCalls, 1);
    assert.equal(stats.totalBatches, 3);
    assert.equal(stats.soldOutBatches, 1);
    assert.equal(stats.paidRevenue, 5000);
    assert.equal(stats.validatedRevenue, 5000);
  } finally {
    BatchModel.aggregate = originalAggregate;
    BatchModel.find = originalFind;
    OrderModel.aggregate = originalOrderAggregate;
  }
});

test("image upload parsing validates mime type and size", () => {
  const tinyPng =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=";
  const parsed = parseImageDataUrl(tinyPng);
  assert.equal(parsed.mimeType, "image/png");
  assert.ok(parsed.buffer.length > 0);

  assert.throws(() => parseImageDataUrl("data:image/gif;base64,R0lGODlhAQABAAAAACw="), /PNG, JPEG or WebP/);
  assert.throws(() => parseImageDataUrl("https://example.com/image.png"), /data URL/);
  assert.throws(
    () => parseImageDataUrl(`data:image/png;base64,${"A".repeat(7_000_000)}`),
    /5 MB or smaller/,
  );
});

test("uploadImageToImgBB requires config and returns the hosted URL with a mocked fetch", async () => {
  const image = parseImageDataUrl(
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=",
  );

  await assert.rejects(uploadImageToImgBB(image, { apiKey: "" }), /not configured/);

  let capturedUrl = "";
  const result = await uploadImageToImgBB(image, {
    apiKey: "test-key",
    fetchImpl: (async (url: string) => {
      capturedUrl = url;
      return {
        ok: true,
        json: async () => ({ data: { url: "https://i.ibb.co/fake/image.png" } }),
      } as Response;
    }) as unknown as typeof fetch,
  });

  assert.equal(result.url, "https://i.ibb.co/fake/image.png");
  assert.ok(capturedUrl.startsWith("https://api.imgbb.com/1/upload"));
});

function dayOffsetIso(offsetDays: number): string {
  return new Date(Date.now() + offsetDays * 86400000).toISOString().slice(0, 10);
}

test("parseCreateBatchInput requires a strictly future harvest date for every listing type", () => {
  // The Ready classification never allows today or a past harvest date.
  for (const listingType of ["ready", "upcoming", undefined]) {
    assert.throws(
      () => parseCreateBatchInput({ ...validCreateBody, listingType, harvestDate: dayOffsetIso(0) }),
      /strictly in the future/,
    );
    assert.throws(
      () => parseCreateBatchInput({ ...validCreateBody, listingType, harvestDate: "2020-01-01" }),
      /strictly in the future/,
    );
    assert.doesNotThrow(
      () => parseCreateBatchInput({ ...validCreateBody, listingType, harvestDate: dayOffsetIso(7) }),
    );
  }
  // invalid listingType values.
  assert.throws(() => parseCreateBatchInput({ ...validCreateBody, listingType: "preorder" }), /must be one of/);
});

test("createBatchForOperator persists listingType and legacy batches serialize as upcoming", async () => {
  const originalCropFind = CropModel.findById;
  const originalCreate = BatchModel.create;
  let capturedDoc: Record<string, unknown> | null = null;

  (CropModel as unknown as { findById: unknown }).findById = () => ({
    lean: async () => ({ _id: new mongoose.Types.ObjectId(CROP_ID), name: "Himsagar Mango", category: "Fruit", isActive: true }),
  });
  (BatchModel as unknown as { create: unknown }).create = async (doc: Record<string, unknown>) => {
    capturedDoc = doc;
    return { toObject: () => ({ _id: new mongoose.Types.ObjectId(BATCH_ID), createdAt: new Date(), updatedAt: new Date(), ...doc }) };
  };

  try {
    const input = parseCreateBatchInput({ ...validCreateBody, listingType: "ready", harvestDate: dayOffsetIso(7) });
    const operator = { id: OPERATOR_ID, farmName: "Barind Mango Growers", name: "Operator", email: "operator@example.com" };
    const created = await createBatchForOperator(operator, input);
    assert.equal(created.listingType, "ready");
    assert.equal((capturedDoc as unknown as Record<string, unknown> | null)?.listingType, "ready");

    // Legacy batch documents without listingType are interpreted as "upcoming".
    const legacy = serializeBatch(fakeBatch() as never);
    assert.equal(legacy.listingType, "upcoming");
  } finally {
    CropModel.findById = originalCropFind;
    BatchModel.create = originalCreate;
  }
});

test("updateOwnBatch persists the legacy listing type classification", async () => {
  const originalFindOne = BatchModel.findOne;
  const originalFindOneAndUpdate = BatchModel.findOneAndUpdate;
  let capturedUpdate: Record<string, unknown> | null = null;

  (BatchModel as unknown as { findOne: unknown }).findOne = () =>
    chain(fakeBatch({ listingType: "upcoming", harvestDate: new Date(Date.now() + 7 * 86400000) }));
  (BatchModel as unknown as { findOneAndUpdate: unknown }).findOneAndUpdate = (
    _filter: unknown,
    update: Record<string, unknown>,
  ) => {
    capturedUpdate = update;
    return {
      populate: () => chain(fakeBatch({ listingType: "ready", harvestDate: new Date(Date.now() + 7 * 86400000) })),
    };
  };

  try {
    const updated = await updateOwnBatch(OPERATOR_ID, BATCH_ID, {
      listingType: "ready",
      harvestDate: dayOffsetIso(7),
    });
    assert.equal(updated.listingType, "ready");
    const setClause = (capturedUpdate as unknown as { $set: Record<string, unknown> }).$set;
    assert.equal(setClause.listingType, "ready");
    assert.ok(setClause.harvestDate instanceof Date);
  } finally {
    BatchModel.findOne = originalFindOne;
    BatchModel.findOneAndUpdate = originalFindOneAndUpdate;
  }
});

test("updateOwnBatch rejects a past harvest date even for a ready batch", async () => {
  const originalFindOne = BatchModel.findOne;
  (BatchModel as unknown as { findOne: unknown }).findOne = () =>
    chain(fakeBatch({ listingType: "upcoming", harvestDate: new Date(Date.now() + 7 * 86400000) }));
  try {
    await assert.rejects(
      updateOwnBatch(OPERATOR_ID, BATCH_ID, { listingType: "ready", harvestDate: "2020-01-01" }),
      /strictly in the future/,
    );
  } finally {
    BatchModel.findOne = originalFindOne;
  }
});

test("updateOwnBatch allows changing the listing type without touching the harvest date", async () => {
  const originalFindOne = BatchModel.findOne;
  const originalFindOneAndUpdate = BatchModel.findOneAndUpdate;
  let capturedUpdate: Record<string, unknown> | null = null;

  (BatchModel as unknown as { findOne: unknown }).findOne = () =>
    chain(fakeBatch({ listingType: "ready", harvestDate: new Date("2020-01-01") }));
  (BatchModel as unknown as { findOneAndUpdate: unknown }).findOneAndUpdate = (
    _filter: unknown,
    update: Record<string, unknown>,
  ) => {
    capturedUpdate = update;
    return { populate: () => chain(fakeBatch({ listingType: "upcoming" })) };
  };

  try {
    await updateOwnBatch(OPERATOR_ID, BATCH_ID, { listingType: "upcoming" });
    const setClause = (capturedUpdate as unknown as { $set: Record<string, unknown> }).$set;
    assert.equal(setClause.listingType, "upcoming");
    assert.equal("harvestDate" in setClause, false);
  } finally {
    BatchModel.findOne = originalFindOne;
    BatchModel.findOneAndUpdate = originalFindOneAndUpdate;
  }
});

test("updateOwnBatch rejects invalid listingType values", async () => {
  const originalFindOne = BatchModel.findOne;
  (BatchModel as unknown as { findOne: unknown }).findOne = () => chain(fakeBatch());
  try {
    await assert.rejects(
      updateOwnBatch(OPERATOR_ID, BATCH_ID, { listingType: "preorder" }),
      /must be one of/,
    );
  } finally {
    BatchModel.findOne = originalFindOne;
  }
});

test("addBatchStock adds incoming stock atomically and runs preorder allocation", async () => {
  const originalFindById = BatchModel.findById;
  const originalFindOneAndUpdate = BatchModel.findOneAndUpdate;
  const originalOrderFindOne = OrderModel.findOne;
  let capturedUpdate: Record<string, unknown> | null = null;

  (BatchModel as unknown as { findById: unknown }).findById = () => ({
    select: () => ({
      lean: async () => ({ operator: new mongoose.Types.ObjectId(OPERATOR_ID), status: "open" }),
    }),
  });
  (BatchModel as unknown as { findOneAndUpdate: unknown }).findOneAndUpdate = (
    _filter: unknown,
    update: Record<string, unknown>,
  ) => {
    capturedUpdate = update;
    return {
      populate: () => chain(fakeBatch({ totalKg: 1010, availableKg: 810 })),
    };
  };
  // Empty preorder queue.
  (OrderModel as unknown as { findOne: unknown }).findOne = () => chain(null);

  try {
    const result = await addBatchStock(
      { userId: OPERATOR_ID, role: "operator" },
      BATCH_ID,
      10,
    );
    assert.deepEqual((capturedUpdate as unknown as { $inc: Record<string, number> }).$inc, {
      totalKg: 10,
      availableKg: 10,
    });
    assert.equal(result.batch.availableKg, 810);
    assert.deepEqual(result.allocation, { released: 0, allocated: [] });
  } finally {
    BatchModel.findById = originalFindById;
    BatchModel.findOneAndUpdate = originalFindOneAndUpdate;
    OrderModel.findOne = originalOrderFindOne;
  }
});

test("addBatchStock is restricted to the batch owner and validates quantity/status", async () => {
  const originalFindById = BatchModel.findById;
  let status = "open";

  (BatchModel as unknown as { findById: unknown }).findById = () => ({
    select: () => ({
      lean: async () => ({
        operator: new mongoose.Types.ObjectId(OTHER_OPERATOR_ID),
        status,
      }),
    }),
  });

  try {
    await assert.rejects(
      addBatchStock({ userId: OPERATOR_ID, role: "operator" }, BATCH_ID, 10),
      /own batches/,
    );
    await assert.rejects(
      addBatchStock({ userId: OPERATOR_ID, role: "operator" }, BATCH_ID, 0),
      /whole number/,
    );
    await assert.rejects(
      addBatchStock({ userId: OPERATOR_ID, role: "operator" }, BATCH_ID, 2.5),
      /whole number/,
    );

    status = "delivered";
    await assert.rejects(
      addBatchStock({ userId: OTHER_OPERATOR_ID, role: "operator" }, BATCH_ID, 10),
      /open or dispatched/,
    );
  } finally {
    BatchModel.findById = originalFindById;
  }
});

function stubOperatorStockEdit(stock: { totalKg: number; availableKg: number }, next: { totalKg: number; availableKg: number }) {
  const originals = {
    findOne: BatchModel.findOne,
    findOneAndUpdate: BatchModel.findOneAndUpdate,
    orderFindOne: OrderModel.findOne,
  };
  let allocationQueries = 0;
  let capturedFilter: Record<string, unknown> | null = null;

  (BatchModel as unknown as { findOne: unknown }).findOne = () => chain(fakeBatch(stock));
  (BatchModel as unknown as { findOneAndUpdate: unknown }).findOneAndUpdate = (
    filter: Record<string, unknown>,
  ) => {
    capturedFilter = filter;
    return { populate: () => chain(fakeBatch(next)) };
  };
  (OrderModel as unknown as { findOne: unknown }).findOne = () => {
    allocationQueries += 1;
    return chain(null);
  };

  return {
    getAllocationQueries: () => allocationQueries,
    getFilter: () => capturedFilter,
    restore() {
      BatchModel.findOne = originals.findOne;
      BatchModel.findOneAndUpdate = originals.findOneAndUpdate;
      OrderModel.findOne = originals.orderFindOne;
    },
  };
}

test("increasing totalKg triggers preorder allocation after the update", async () => {
  const world = stubOperatorStockEdit(
    { totalKg: 1000, availableKg: 800 },
    { totalKg: 1050, availableKg: 850 },
  );
  try {
    const updated = await updateOwnBatch(OPERATOR_ID, BATCH_ID, { totalKg: 1050 });
    assert.equal(updated.totalKg, 1050);
    assert.ok(world.getAllocationQueries() >= 1);
  } finally {
    world.restore();
  }
});

test("totalKg edits that do not increase available stock skip allocation", async () => {
  for (const body of [{ totalKg: 1000 }, { totalKg: 900 }, { title: "New title" }]) {
    const world = stubOperatorStockEdit(
      { totalKg: 1000, availableKg: 800 },
      { totalKg: 1000, availableKg: 800 },
    );
    try {
      await updateOwnBatch(OPERATOR_ID, BATCH_ID, body);
      assert.equal(world.getAllocationQueries(), 0);
    } finally {
      world.restore();
    }
  }
});

test("quantity edits are guarded against concurrent stock changes", async () => {
  const world = stubOperatorStockEdit(
    { totalKg: 1000, availableKg: 800 },
    { totalKg: 1050, availableKg: 850 },
  );
  try {
    await updateOwnBatch(OPERATOR_ID, BATCH_ID, { totalKg: 1050 });
    assert.equal(world.getFilter()?.totalKg, 1000);
    assert.equal(world.getFilter()?.availableKg, 800);
  } finally {
    world.restore();
  }
});

// --- Phase 5B regression tests: current-schema reference fields -------------
// These capture the actual aggregation pipelines / find filters the service
// sends, so the legacy `batch`/`order` field regressions cannot reappear
// behind wholesale aggregate mocks.

test("getOperatorStats matches orders by batchId (current schema)", async () => {
  const originalBatchAggregate = BatchModel.aggregate;
  const originalBatchFind = BatchModel.find;
  const originalOrderAggregate = OrderModel.aggregate;
  let capturedPipeline: Array<Record<string, unknown>> = [];

  (BatchModel as unknown as { aggregate: unknown }).aggregate = async () => [
    { totalBatches: 1, openBatches: 1, soldOutBatches: 0, dispatchedBatches: 0, deliveredBatches: 0, cancelledBatches: 0 },
  ];
  (BatchModel as unknown as { find: unknown }).find = () => chain([fakeBatch()]);
  (OrderModel as unknown as { aggregate: unknown }).aggregate = async (pipeline: Array<Record<string, unknown>>) => {
    capturedPipeline = pipeline;
    return [{ totalOrders: 4, pendingOrders: 1, totalKgSold: 90, paidRevenue: 10800 }];
  };

  try {
    const stats = await getOperatorStats(OPERATOR_ID);
    const match = capturedPipeline[0]?.$match as Record<string, unknown>;
    assert.equal("batch" in match, false, "must not match the legacy batch field");
    const batchIdClause = match.batchId as { $in: unknown[] };
    assert.equal(String(batchIdClause.$in[0]), BATCH_ID);
    assert.equal(stats.totalOrders, 4);
    assert.equal(stats.totalKgSold, 90);
    assert.equal(stats.paidRevenue, 10800);
  } finally {
    BatchModel.aggregate = originalBatchAggregate;
    BatchModel.find = originalBatchFind;
    OrderModel.aggregate = originalOrderAggregate;
  }
});

test("getOperatorStats with no orders returns the zeroed shape", async () => {
  const originalBatchAggregate = BatchModel.aggregate;
  const originalBatchFind = BatchModel.find;
  const originalOrderAggregate = OrderModel.aggregate;

  (BatchModel as unknown as { aggregate: unknown }).aggregate = async () => [];
  (BatchModel as unknown as { find: unknown }).find = () => chain([]);
  (OrderModel as unknown as { aggregate: unknown }).aggregate = async () => [];

  try {
    const stats = await getOperatorStats(OPERATOR_ID);
    assert.equal(stats.totalOrders, 0);
    assert.equal(stats.totalKgSold, 0);
    assert.equal(stats.paidRevenue, 0);
    assert.equal(stats.validatedRevenue, 0);
  } finally {
    BatchModel.aggregate = originalBatchAggregate;
    BatchModel.find = originalBatchFind;
    OrderModel.aggregate = originalOrderAggregate;
  }
});

test("admin batch order summaries match and group by batchId, associating orders correctly", async () => {
  const originalBatchFind = BatchModel.find;
  const originalBatchCount = BatchModel.countDocuments;
  const originalOrderAggregate = OrderModel.aggregate;
  const otherBatchId = "507f1f77bcf86cd799439044";
  let capturedPipeline: Array<Record<string, unknown>> = [];

  (BatchModel as unknown as { find: unknown }).find = () => chain([fakeBatch(), fakeBatch({ _id: new mongoose.Types.ObjectId(otherBatchId), title: "Other Lot" })]);
  (BatchModel as unknown as { countDocuments: unknown }).countDocuments = async () => 2;
  (OrderModel as unknown as { aggregate: unknown }).aggregate = async (pipeline: Array<Record<string, unknown>>) => {
    capturedPipeline = pipeline;
    return [
      { _id: new mongoose.Types.ObjectId(BATCH_ID), totalOrders: 3, pendingOrders: 1, paidOrders: 2, paidRevenue: 2500 },
      { _id: new mongoose.Types.ObjectId(otherBatchId), totalOrders: 1, pendingOrders: 0, paidOrders: 1, paidRevenue: 700 },
    ];
  };

  try {
    const result = await listAdminBatches({ page: 1, limit: 10 });
    const match = capturedPipeline[0]?.$match as Record<string, unknown>;
    assert.equal("batch" in match, false, "must not match the legacy batch field");
    assert.ok(match.batchId, "must match by batchId");
    const group = capturedPipeline[1]?.$group as Record<string, unknown>;
    assert.equal(group._id, "$batchId");

    const byId = new Map(result.data.map((b) => [b.id, b.orderSummary]));
    assert.deepEqual(byId.get(BATCH_ID), { totalOrders: 3, pendingOrders: 1, paidOrders: 2, paidRevenue: 2500 });
    assert.deepEqual(byId.get(otherBatchId), { totalOrders: 1, pendingOrders: 0, paidOrders: 1, paidRevenue: 700 });
  } finally {
    BatchModel.find = originalBatchFind;
    BatchModel.countDocuments = originalBatchCount;
    OrderModel.aggregate = originalOrderAggregate;
  }
});

test("listBatchOrders looks up payments by orderId and associates each payment with its own order", async () => {
  const originalFindOne = BatchModel.findOne;
  const originalFind = OrderModel.find;
  const originalCount = OrderModel.countDocuments;
  const originalAggregate = OrderModel.aggregate;
  const originalPaymentFind = PaymentModel.find;

  const orderA = "507f1f77bcf86cd799439055";
  const orderB = "507f1f77bcf86cd799439056";
  let capturedPaymentFilter: Record<string, unknown> = {};

  (BatchModel as unknown as { findOne: unknown }).findOne = () => chain(fakeBatch());
  (OrderModel as unknown as { countDocuments: unknown }).countDocuments = async () => 2;
  (OrderModel as unknown as { find: unknown }).find = () =>
    chain([
      {
        _id: new mongoose.Types.ObjectId(orderA),
        batchId: new mongoose.Types.ObjectId(BATCH_ID),
        user: new mongoose.Types.ObjectId("507f1f77bcf86cd799439066"),
        quantityKg: 10,
        pricePerKg: 120,
        deliveryCharge: 60,
        totalAmount: 1260,
        status: "confirmed",
        paymentStatus: "paid",
        orderType: "normal",
        buyerName: "Buyer A",
        buyerEmail: "a@example.com",
        buyerPhone: "01111111111",
        deliveryAddress: "House A",
        deliveryDistrict: "Dhaka",
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        _id: new mongoose.Types.ObjectId(orderB),
        batchId: new mongoose.Types.ObjectId(BATCH_ID),
        user: new mongoose.Types.ObjectId("507f1f77bcf86cd799439067"),
        quantityKg: 5,
        pricePerKg: 120,
        deliveryCharge: 60,
        totalAmount: 660,
        status: "pending",
        paymentStatus: "unpaid",
        orderType: "normal",
        buyerName: "Buyer B",
        buyerEmail: "b@example.com",
        buyerPhone: "01222222222",
        deliveryAddress: "House B",
        deliveryDistrict: "Dhaka",
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);
  (OrderModel as unknown as { aggregate: unknown }).aggregate = async () => [
    { totalOrders: 2, totalQuantityKg: 15, pendingOrders: 1, paidOrders: 1, paidRevenue: 1260 },
  ];
  (PaymentModel as unknown as { find: unknown }).find = (filter: Record<string, unknown>) => {
    capturedPaymentFilter = filter;
    return chain([
      {
        _id: new mongoose.Types.ObjectId("507f1f77bcf86cd799439077"),
        orderId: new mongoose.Types.ObjectId(orderA),
        tranId: "KH-TEST-A",
        amount: 1260,
        currency: "BDT",
        status: "VALID",
      },
      {
        _id: new mongoose.Types.ObjectId("507f1f77bcf86cd799439078"),
        orderId: new mongoose.Types.ObjectId(orderB),
        tranId: "KH-TEST-B",
        amount: 660,
        currency: "BDT",
        status: "initiated",
      },
    ]);
  };

  try {
    const result = await listBatchOrders(OPERATOR_ID, BATCH_ID, { page: 1, limit: 10 });

    assert.equal("order" in capturedPaymentFilter, false, "must not query the legacy order field");
    const orderIdClause = capturedPaymentFilter.orderId as { $in: unknown[] };
    assert.deepEqual(orderIdClause.$in.map(String).sort(), [orderA, orderB].sort());

    const byId = new Map(result.data.map((o) => [o.id, o]));
    assert.equal(byId.get(orderA)?.paymentStatus, "VALID");
    assert.equal(byId.get(orderA)?.paymentTranId, "KH-TEST-A");
    assert.equal(byId.get(orderB)?.paymentStatus, "initiated");
    assert.equal(byId.get(orderB)?.paymentTranId, "KH-TEST-B");
  } finally {
    BatchModel.findOne = originalFindOne;
    OrderModel.find = originalFind;
    OrderModel.countDocuments = originalCount;
    OrderModel.aggregate = originalAggregate;
    PaymentModel.find = originalPaymentFind;
  }
});

test("listBatchOrders with no orders returns the empty shape and skips the payment lookup", async () => {
  const originalFindOne = BatchModel.findOne;
  const originalFind = OrderModel.find;
  const originalCount = OrderModel.countDocuments;
  const originalAggregate = OrderModel.aggregate;
  const originalPaymentFind = PaymentModel.find;
  let paymentFindCalled = false;

  (BatchModel as unknown as { findOne: unknown }).findOne = () => chain(fakeBatch());
  (OrderModel as unknown as { countDocuments: unknown }).countDocuments = async () => 0;
  (OrderModel as unknown as { find: unknown }).find = () => chain([]);
  (OrderModel as unknown as { aggregate: unknown }).aggregate = async () => [];
  (PaymentModel as unknown as { find: unknown }).find = () => {
    paymentFindCalled = true;
    return chain([]);
  };

  try {
    const result = await listBatchOrders(OPERATOR_ID, BATCH_ID, { page: 1, limit: 10 });
    assert.equal(result.data.length, 0);
    assert.deepEqual(result.summary, {
      totalOrders: 0,
      totalQuantityKg: 0,
      pendingOrders: 0,
      paidOrders: 0,
      paidRevenue: 0,
    });
    assert.equal(paymentFindCalled, false);
  } finally {
    BatchModel.findOne = originalFindOne;
    OrderModel.find = originalFind;
    OrderModel.countDocuments = originalCount;
    OrderModel.aggregate = originalAggregate;
    PaymentModel.find = originalPaymentFind;
  }
});
