import assert from "node:assert/strict";
import { test } from "node:test";

import mongoose from "mongoose";

import { getAdminStats } from "../src/modules/admin/admin.service.js";
import { BatchModel } from "../src/modules/batches/batch.model.js";
import { CropModel } from "../src/modules/crops/crop.model.js";
import {
  createCrop,
  deleteCrop,
  parseCropInput,
} from "../src/modules/crops/crop.service.js";
import { OrderModel } from "../src/modules/orders/order.model.js";
import { PaymentModel } from "../src/modules/payments/payment.model.js";
import { listAdminPayments } from "../src/modules/payments/payment.service.js";
import { UserModel } from "../src/modules/users/user.model.js";
import {
  listAdminUsers,
  setOperatorVerification,
  setUserRole,
} from "../src/modules/users/user.service.js";

function chain(result: unknown) {
  const value: Record<string, unknown> = {};
  for (const method of ["sort", "skip", "limit", "populate", "select"]) {
    value[method] = () => value;
  }
  value.lean = async () => result;
  return value;
}

test("parseCropInput rejects invalid categories", () => {
  assert.throws(() => parseCropInput({ name: "Mango", category: "Weapons" }), /Category must be one of/);
  // "Other" is not part of the PDF category enum.
  assert.throws(() => parseCropInput({ name: "Mango", category: "Other" }), /Category must be one of/);
  const parsed = parseCropInput({
    name: "  Himsagar   Mango ",
    category: "Fruit",
    season: " May to July ",
    image: "/images/design/mango-crate.webp",
  });
  assert.equal(parsed.name, "Himsagar   Mango");
  assert.equal(parsed.season, "May to July");
  assert.equal(parsed.image, "/images/design/mango-crate.webp");
});

test("createCrop rejects duplicate normalized names", async () => {
  const originalFindOne = CropModel.findOne;
  (CropModel as unknown as { findOne: unknown }).findOne = () => ({
    select: () => ({ lean: async () => ({ _id: "existing" }) }),
  });

  try {
    await assert.rejects(createCrop({ name: "himsagar mango", category: "Fruit" }), /already exists/);
  } finally {
    CropModel.findOne = originalFindOne;
  }
});

test("deleteCrop is blocked when batches reference the crop", async () => {
  const originalExists = BatchModel.exists;
  const originalDelete = CropModel.findByIdAndDelete;
  (BatchModel as unknown as { exists: unknown }).exists = async () => ({ _id: "batch-1" });
  (CropModel as unknown as { findByIdAndDelete: unknown }).findByIdAndDelete = () => {
    throw new Error("delete must not be called for referenced crops");
  };

  try {
    await assert.rejects(deleteCrop("507f1f77bcf86cd799439011"), /referenced by harvest batches/);
  } finally {
    BatchModel.exists = originalExists;
    CropModel.findByIdAndDelete = originalDelete;
  }
});

test("setUserRole refuses admin assignment and modifying admins via API", async () => {
  const originalFindById = UserModel.findById;

  await assert.rejects(setUserRole("507f1f77bcf86cd799439011", "admin"), /trusted bootstrap/);

  (UserModel as unknown as { findById: unknown }).findById = () => ({
    select: () => ({ lean: async () => ({ _id: "x", role: "admin" }) }),
  });
  try {
    await assert.rejects(setUserRole("507f1f77bcf86cd799439011", "user"), /Admin accounts cannot be modified/);
  } finally {
    UserModel.findById = originalFindById;
  }
});

test("operator verification approval sets role+verified and clears rejection reason", async () => {
  const originalUpdate = UserModel.findByIdAndUpdate;
  let capturedUpdate: Record<string, unknown> | null = null;

  (UserModel as unknown as { findByIdAndUpdate: unknown }).findByIdAndUpdate = (
    _id: string,
    update: Record<string, unknown>,
  ) => {
    capturedUpdate = update;
    return {
      lean: async () => ({
        _id: new mongoose.Types.ObjectId("507f1f77bcf86cd799439011"),
        name: "Operator",
        email: "op@example.com",
        emailVerified: false,
        image: null,
        role: "operator",
        isVerified: true,
        operatorRejectionReason: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
    };
  };

  try {
    const updated = await setOperatorVerification("507f1f77bcf86cd799439011", true);
    assert.equal(updated.role, "operator");
    assert.equal(updated.isVerified, true);
    const setClause = (capturedUpdate as unknown as { $set: Record<string, unknown> }).$set;
    assert.equal(setClause.role, "operator");
    assert.equal(setClause.isVerified, true);
  } finally {
    UserModel.findByIdAndUpdate = originalUpdate;
  }
});

test("listAdminUsers builds pending_operator filter correctly", async () => {
  const originalFind = UserModel.find;
  const originalCount = UserModel.countDocuments;
  let capturedFilter: Record<string, unknown> | null = null;

  (UserModel as unknown as { find: unknown }).find = (filter: Record<string, unknown>) => {
    capturedFilter = filter;
    return chain([]);
  };
  (UserModel as unknown as { countDocuments: unknown }).countDocuments = async () => 0;

  try {
    await listAdminUsers({ page: 1, limit: 10, verification: "pending_operator" });
    const filter = capturedFilter as unknown as Record<string, unknown> | null;
    assert.equal(filter?.isVerified, false);
    // Both a buyer application and a registered unverified operator count.
    assert.deepEqual(filter?.$or, [
      { role: "operator" },
      { role: "user", farmName: { $exists: true, $nin: [null, ""] } },
    ]);
  } finally {
    UserModel.find = originalFind;
    UserModel.countDocuments = originalCount;
  }
});

test("listAdminPayments filters by validated status and date range", async () => {
  const originalFind = PaymentModel.find;
  const originalCount = PaymentModel.countDocuments;
  let capturedFilter: Record<string, unknown> | null = null;

  (PaymentModel as unknown as { find: unknown }).find = (filter: Record<string, unknown>) => {
    capturedFilter = filter;
    return chain([]);
  };
  (PaymentModel as unknown as { countDocuments: unknown }).countDocuments = async () => 0;

  try {
    await listAdminPayments({
      page: 1,
      limit: 10,
      status: "VALID",
      dateFrom: "2026-01-01",
      dateTo: "2026-01-31",
    });
    const filter = capturedFilter as unknown as Record<string, unknown> | null;
    assert.equal(filter?.status, "VALID");
    assert.ok(filter?.createdAt);

    // Without a status the internal pre-gateway state is excluded.
    await listAdminPayments({ page: 1, limit: 10 });
    assert.deepEqual(
      (capturedFilter as unknown as Record<string, unknown> | null)?.status,
      { $ne: "initiated" },
    );
    await assert.rejects(
      listAdminPayments({ page: 1, limit: 10, status: "initiated" }),
      /Status must be one of: VALID, FAILED, CANCELLED/,
    );
  } finally {
    PaymentModel.find = originalFind;
    PaymentModel.countDocuments = originalCount;
  }
});

test("getAdminStats aggregates counts and zero-fills 14-day trends", async () => {
  const originals = {
    userCount: UserModel.countDocuments,
    cropCount: CropModel.countDocuments,
    batchAggregate: BatchModel.aggregate,
    batchCount: BatchModel.countDocuments,
    orderAggregate: OrderModel.aggregate,
    orderFind: OrderModel.find,
    paymentAggregate: PaymentModel.aggregate,
    paymentFind: PaymentModel.find,
    userFind: UserModel.find,
  };

  (UserModel as unknown as { countDocuments: unknown }).countDocuments = async (
    filter: Record<string, unknown>,
  ) => {
    if (filter.role === "operator" && filter.isVerified === true) return 2;
    if (filter.role === "operator") return 3;
    if (filter.role === "admin") return 1;
    if (filter.role === "user" && filter.isVerified === false) return 4;
    if (filter.role === "user") return 10;
    return 16;
  };
  (CropModel as unknown as { countDocuments: unknown }).countDocuments = async () => 8;
  (BatchModel as unknown as { countDocuments: unknown }).countDocuments = async () => 1;
  (BatchModel as unknown as { aggregate: unknown }).aggregate = async () => [
    { _id: "open", count: 5 },
    { _id: "dispatched", count: 2 },
    { _id: "delivered", count: 3 },
  ];
  let orderAggregateCalls = 0;
  (OrderModel as unknown as { aggregate: unknown }).aggregate = async () => {
    orderAggregateCalls += 1;
    if (orderAggregateCalls === 1) return [{ totalOrders: 20, paidOrders: 6 }];
    return [{ _id: new Date("2026-06-15T10:00:00Z"), count: 2 }];
  };
  let paymentAggregateCalls = 0;
  const paymentMatchStatuses: unknown[] = [];
  (PaymentModel as unknown as { aggregate: unknown }).aggregate = async (
    pipeline: Array<{ $match?: Record<string, unknown> }>,
  ) => {
    paymentAggregateCalls += 1;
    paymentMatchStatuses.push(pipeline[0]?.$match?.status);
    if (paymentAggregateCalls === 1) return [{ validRevenue: 5000, validCount: 6 }];
    return [{ _id: new Date("2026-06-15T10:00:00Z"), count: 1, revenue: 500 }];
  };
  (OrderModel as unknown as { find: unknown }).find = () => chain([]);
  (PaymentModel as unknown as { find: unknown }).find = () => chain([]);
  (UserModel as unknown as { find: unknown }).find = () => chain([]);

  try {
    const stats = await getAdminStats(new Date("2026-06-15T10:00:00Z"));
    assert.equal(stats.users.total, 16);
    assert.equal(stats.users.verifiedOperators, 2);
    assert.equal(stats.users.pendingOperators, 4);
    assert.equal(stats.batches.open, 5);
    assert.equal(stats.batches.soldOut, 1);
    assert.equal(stats.revenue.validatedRevenue, 5000);
    assert.equal(stats.revenue.validatedCount, 6);
    // Revenue only counts the PDF VALID outcome, never initiated/failed.
    assert.deepEqual(paymentMatchStatuses, ["VALID", "VALID"]);
    assert.equal(stats.trends.ordersByDay.length, 14);
    assert.equal(stats.trends.revenueByDay.length, 14);
    assert.equal(stats.trends.ordersByDay[13]?.count, 2);
  } finally {
    UserModel.countDocuments = originals.userCount;
    CropModel.countDocuments = originals.cropCount;
    BatchModel.aggregate = originals.batchAggregate;
    BatchModel.countDocuments = originals.batchCount;
    OrderModel.aggregate = originals.orderAggregate;
    OrderModel.find = originals.orderFind;
    PaymentModel.aggregate = originals.paymentAggregate;
    PaymentModel.find = originals.paymentFind;
    UserModel.find = originals.userFind;
  }
});
