import mongoose from "mongoose";

import { BatchModel } from "../batches/batch.model.js";
import { CropModel } from "../crops/crop.model.js";
import { OrderModel, PAID_ORDER_STATUSES } from "../orders/order.model.js";
import { serializeOrder } from "../orders/order.service.js";
import { PaymentModel } from "../payments/payment.model.js";
import { serializePayment } from "../payments/payment.service.js";
import { UserModel, type UserLeanDocument } from "../users/user.model.js";
import { serializeAdminUser } from "../users/user.service.js";

interface DayCountRow {
  _id: Date | string;
  count: number;
  revenue?: number;
}

function startOfUtcDay(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

function buildDaySeries(rows: DayCountRow[], days: number, now: Date) {
  const byDay = new Map<string, DayCountRow>();
  for (const row of rows) {
    const key = new Date(row._id).toISOString().slice(0, 10);
    byDay.set(key, row);
  }

  const series: { date: string; count: number; revenue: number }[] = [];
  for (let offset = days - 1; offset >= 0; offset -= 1) {
    const day = new Date(startOfUtcDay(now).getTime() - offset * 86400000);
    const key = day.toISOString().slice(0, 10);
    const row = byDay.get(key);
    series.push({ date: key, count: row?.count ?? 0, revenue: row?.revenue ?? 0 });
  }
  return series;
}

/**
 * Platform-wide admin statistics.
 * Revenue definition: sum of `amount` over payments with the PDF outcome
 * status "VALID" (server-validated by SSLCommerz). The internal `initiated`
 * state and FAILED/CANCELLED payments are excluded.
 */
export async function getAdminStats(now: Date = new Date()) {
  const [
    totalUsers,
    totalOperators,
    verifiedOperators,
    pendingOperators,
    totalAdmins,
    totalBuyers,
    activeCrops,
    batchStatsRows,
    orderStatsRows,
    revenueRows,
    paidOrderRows,
  ] = await Promise.all([
    UserModel.countDocuments({}),
    UserModel.countDocuments({ role: "operator" }),
    UserModel.countDocuments({ role: "operator", isVerified: true }),
    UserModel.countDocuments({
      role: "user",
      isVerified: false,
      farmName: { $exists: true, $nin: [null, ""] },
    }),
    UserModel.countDocuments({ role: "admin" }),
    UserModel.countDocuments({ role: "user" }),
    CropModel.countDocuments({ isActive: true }),
    BatchModel.aggregate([
      {
        $group: {
          _id: "$status",
          count: { $sum: 1 },
        },
      },
    ]),
    OrderModel.aggregate([
      {
        $group: {
          _id: null,
          totalOrders: { $sum: 1 },
          paidOrders: { $sum: { $cond: [{ $in: ["$status", PAID_ORDER_STATUSES] }, 1, 0] } },
        },
      },
    ]),
    PaymentModel.aggregate([
      { $match: { status: "VALID" } },
      { $group: { _id: null, validRevenue: { $sum: "$amount" }, validCount: { $sum: 1 } } },
    ]),
    OrderModel.aggregate([
      { $match: { status: { $in: PAID_ORDER_STATUSES } } },
      { $group: { _id: null, paidRevenue: { $sum: "$totalAmount" } } },
    ]),
  ]);

  const batchCounts = new Map<string, number>();
  for (const row of batchStatsRows as { _id: string; count: number }[]) {
    batchCounts.set(row._id, row.count);
  }

  const soldOutBatches = await BatchModel.countDocuments({ status: "open", availableKg: 0 });

  const windowStart = new Date(startOfUtcDay(now).getTime() - 13 * 86400000);
  const [orderTrendRows, revenueTrendRows] = await Promise.all([
    OrderModel.aggregate([
      { $match: { createdAt: { $gte: windowStart } } },
      {
        $group: {
          _id: { $dateTrunc: { date: "$createdAt", unit: "day" } },
          count: { $sum: 1 },
        },
      },
      { $sort: { _id: 1 } },
    ]),
    PaymentModel.aggregate([
      { $match: { status: "VALID", createdAt: { $gte: windowStart } } },
      {
        $group: {
          _id: { $dateTrunc: { date: "$createdAt", unit: "day" } },
          count: { $sum: 1 },
          revenue: { $sum: "$amount" },
        },
      },
      { $sort: { _id: 1 } },
    ]),
  ]);

  const [recentOrders, recentPayments, recentUsers] = await Promise.all([
    OrderModel.find({})
      .sort({ createdAt: -1 })
      .limit(5)
      .populate("batch", "title cropName district harvestDate image farmName status")
      .lean(),
    PaymentModel.find({ status: { $ne: "initiated" } })
      .sort({ createdAt: -1 })
      .limit(5)
      .populate("orderId", "status quantityKg totalAmount")
      .lean(),
    UserModel.find({}).sort({ createdAt: -1 }).limit(5).lean(),
  ]);

  const orderStats = orderStatsRows[0] as { totalOrders: number; paidOrders: number } | undefined;
  const revenue = revenueRows[0] as { validRevenue: number; validCount: number } | undefined;

  return {
    users: {
      total: totalUsers,
      buyers: totalBuyers,
      operators: totalOperators,
      verifiedOperators,
      pendingOperators,
      admins: totalAdmins,
    },
    crops: { active: activeCrops },
    batches: {
      total: [...batchCounts.values()].reduce((sum, count) => sum + count, 0),
      open: batchCounts.get("open") ?? 0,
      soldOut: soldOutBatches,
      dispatched: batchCounts.get("dispatched") ?? 0,
      delivered: batchCounts.get("delivered") ?? 0,
      cancelled: batchCounts.get("cancelled") ?? 0,
    },
    orders: {
      total: orderStats?.totalOrders ?? 0,
      paid: orderStats?.paidOrders ?? 0,
    },
    revenue: {
      validatedRevenue: revenue?.validRevenue ?? 0,
      validatedCount: revenue?.validCount ?? 0,
      paidOrdersRevenue: (paidOrderRows[0] as { paidRevenue?: number } | undefined)?.paidRevenue ?? 0,
    },
    trends: {
      ordersByDay: buildDaySeries(orderTrendRows as DayCountRow[], 14, now),
      revenueByDay: buildDaySeries(revenueTrendRows as DayCountRow[], 14, now),
    },
    recentActivity: {
      orders: (recentOrders as unknown[]).map((order) =>
        serializeOrder(order as Parameters<typeof serializeOrder>[0]),
      ),
      payments: (recentPayments as unknown[]).map((payment) =>
        serializePayment(payment as Parameters<typeof serializePayment>[0]),
      ),
      users: (recentUsers as unknown as UserLeanDocument[]).map(serializeAdminUser),
    },
  };
}

export function isValidObjectId(id: string): boolean {
  return mongoose.Types.ObjectId.isValid(id);
}
