import assert from "node:assert/strict";
import { test } from "node:test";

import mongoose from "mongoose";

import { CropModel } from "../src/modules/crops/crop.model.js";
import { BatchModel } from "../src/modules/batches/batch.model.js";
import {
  assertBatchTransition,
  createBatchForOperator,
  deleteOwnBatch,
  getOperatorStats,
  getOwnBatch,
  listBatchOrders,
  parseCreateBatchInput,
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
    status: "Open",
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
};

test("parseCreateBatchInput validates quantities, price and harvest date", () => {
  const parsed = parseCreateBatchInput(validCreateBody);
  assert.equal(parsed.totalKg, 1000);
  assert.equal("availableKg" in parsed, false);

  assert.throws(() => parseCreateBatchInput({ ...validCreateBody, minOrderKg: 2000 }), /cannot exceed/);
  assert.throws(() => parseCreateBatchInput({ ...validCreateBody, pricePerKg: 0 }), /positive/);
  assert.throws(() => parseCreateBatchInput({ ...validCreateBody, totalKg: 10.5 }), /whole number/);
  assert.throws(
    () => parseCreateBatchInput({ ...validCreateBody, harvestDate: "2020-01-01" }),
    /cannot be in the past/,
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
    const operator = { id: OPERATOR_ID, farmName: "Barind Mango Growers", name: "Operator" };

    await assert.rejects(createBatchForOperator(operator, input), /inactive/);

    (CropModel as unknown as { findById: unknown }).findById = () => ({
      lean: async () => ({ _id: new mongoose.Types.ObjectId(CROP_ID), name: "Himsagar Mango", category: "Fruit", isActive: true }),
    });

    const created = await createBatchForOperator(operator, input);
    assert.equal(created.status, "Open");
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
      chain(fakeBatch({ status: "Dispatched" }));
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
  assertBatchTransition("Open", "Dispatched");
  assertBatchTransition("Dispatched", "Delivered");
  assertBatchTransition("Open", "Cancelled");
  assert.throws(() => assertBatchTransition("Open", "Delivered"), /cannot move/);
  assert.throws(() => assertBatchTransition("Delivered", "Open"), /cannot move/);
  assert.throws(() => assertBatchTransition("Cancelled", "Open"), /cannot move/);
});

test("cancelling a batch cancels pending orders and moves paid orders/payments to refund_pending", async () => {
  const originalFindOne = BatchModel.findOne;
  const originalFindOneAndUpdate = BatchModel.findOneAndUpdate;
  const originalOrderFind = OrderModel.find;
  const originalOrderUpdateMany = OrderModel.updateMany;
  const originalPaymentUpdateMany = PaymentModel.updateMany;
  const orderUpdates: unknown[] = [];
  const paymentUpdates: unknown[] = [];

  (BatchModel as unknown as { findOne: unknown }).findOne = () => ({
    lean: async () => fakeBatch({ status: "Open" }),
  });
  (BatchModel as unknown as { findOneAndUpdate: unknown }).findOneAndUpdate = () =>
    chain(fakeBatch({ status: "Cancelled" }));
  (OrderModel as unknown as { find: unknown }).find = () =>
    chain([{ _id: new mongoose.Types.ObjectId("507f1f77bcf86cd799439044") }]);
  (OrderModel as unknown as { updateMany: unknown }).updateMany = async (
    filter: unknown,
    update: unknown,
  ) => {
    orderUpdates.push({ filter, update });
    return { modifiedCount: 1 };
  };
  (PaymentModel as unknown as { updateMany: unknown }).updateMany = async (
    filter: unknown,
    update: unknown,
  ) => {
    paymentUpdates.push({ filter, update });
    return { modifiedCount: 1 };
  };

  try {
    const result = await transitionBatchStatus(BATCH_ID, "Cancelled", OPERATOR_ID);
    assert.equal(result.status, "Cancelled");
    assert.equal(orderUpdates.length, 2);
    assert.equal(paymentUpdates.length, 1);
    assert.match(JSON.stringify(paymentUpdates), /refund_pending/);
  } finally {
    BatchModel.findOne = originalFindOne;
    BatchModel.findOneAndUpdate = originalFindOneAndUpdate;
    OrderModel.find = originalOrderFind;
    OrderModel.updateMany = originalOrderUpdateMany;
    PaymentModel.updateMany = originalPaymentUpdateMany;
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
        status: "pending_payment",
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
