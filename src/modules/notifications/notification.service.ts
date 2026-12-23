import mongoose, { Types } from "mongoose";

import { HttpError } from "../../common/http-error.js";
import { BatchModel, type BatchStatus } from "../batches/batch.model.js";
import { OrderModel, type OrderStatus } from "../orders/order.model.js";
import { PaymentModel, type PaymentStatus } from "../payments/payment.model.js";
import { UserModel, serializeAuthenticatedUser, type UserLeanDocument } from "../users/user.model.js";
import type { AuthenticatedUser } from "../users/user.types.js";

export const NOTIFICATION_CATEGORIES = ["order", "payment", "operator", "batch", "admin"] as const;

export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number];

export interface NotificationItem {
  id: string;
  type: string;
  category: NotificationCategory;
  title: string;
  message: string;
  createdAt: Date;
  isRead: boolean;
  actionUrl: string;
}

type RawNotificationEvent = Omit<NotificationItem, "isRead">;

const CANDIDATE_LIMIT = 100;
const ADMIN_CANDIDATE_LIMIT = 50;

interface OrderLean {
  _id: Types.ObjectId;
  batchId: Types.ObjectId;
  quantityKg: number;
  totalAmount: number;
  status: OrderStatus;
  paymentStatus?: string;
  createdAt: Date;
  updatedAt: Date;
}

interface PaymentLean {
  _id: Types.ObjectId;
  order: Types.ObjectId;
  amount: number;
  currency: string;
  status: PaymentStatus;
  validatedAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

interface BatchLean {
  _id: Types.ObjectId;
  title: string;
  cropName: string;
  status: BatchStatus;
  createdAt: Date;
  updatedAt: Date;
}

interface PendingOperatorLean {
  _id: Types.ObjectId;
  name: string;
  farmName?: string | null;
  createdAt: Date;
}

function parseLastReadAt(user: AuthenticatedUser): Date | null {
  if (!user.notificationsLastReadAt) return null;
  const parsed = new Date(user.notificationsLastReadAt);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export function buildNotificationFeed(
  events: RawNotificationEvent[],
  lastReadAt: Date | null,
  options: { category?: NotificationCategory; unreadOnly?: boolean; limit: number },
) {
  const withReadState: NotificationItem[] = events.map((event) => ({
    ...event,
    isRead: lastReadAt ? event.createdAt.getTime() <= lastReadAt.getTime() : false,
  }));

  // Newest first; stable id tie-break for identical timestamps, then dedupe.
  const sorted = [...withReadState].sort((a, b) => {
    const byDate = b.createdAt.getTime() - a.createdAt.getTime();
    return byDate !== 0 ? byDate : a.id.localeCompare(b.id);
  });

  const seen = new Set<string>();
  const deduped = sorted.filter((event) => {
    if (seen.has(event.id)) return false;
    seen.add(event.id);
    return true;
  });

  const unread = deduped.filter((event) => !event.isRead).length;
  const summary = {
    total: deduped.length,
    unread,
    read: deduped.length - unread,
  };

  const filtered = deduped.filter((event) => {
    if (options.category && event.category !== options.category) return false;
    if (options.unreadOnly && event.isRead) return false;
    return true;
  });

  return {
    notifications: filtered.slice(0, options.limit),
    summary,
  };
}

function batchTitle(batchMap: Map<string, BatchLean>, batchId: Types.ObjectId): string {
  return batchMap.get(String(batchId))?.title ?? "a harvest batch";
}

async function deriveBuyerEvents(user: AuthenticatedUser): Promise<RawNotificationEvent[]> {
  const [orders, payments] = await Promise.all([
    OrderModel.find({ user: user.id })
      .sort({ createdAt: -1 })
      .limit(CANDIDATE_LIMIT)
      .lean(),
    PaymentModel.find({ user: user.id })
      .sort({ createdAt: -1 })
      .limit(CANDIDATE_LIMIT)
      .lean(),
  ]);

  const leanOrders = orders as unknown as OrderLean[];
  const leanPayments = payments as unknown as PaymentLean[];

  const batchIds = [...new Map(leanOrders.map((order) => [String(order.batchId), order.batchId])).values()];
  const batches =
    batchIds.length > 0
      ? ((await BatchModel.find({ _id: { $in: batchIds } })
          .select("title cropName status updatedAt")
          .lean()) as unknown as BatchLean[])
      : [];
  const batchMap = new Map(batches.map((batch) => [String(batch._id), batch]));

  const refundPendingOrderIds = new Set(
    leanPayments.filter((payment) => payment.status === "refund_pending").map((payment) => String(payment.order)),
  );

  const events: RawNotificationEvent[] = [];

  for (const order of leanOrders) {
    const title = batchTitle(batchMap, order.batchId);
    events.push({
      id: `order_created:${order._id}`,
      type: "order_created",
      category: "order",
      title: "Pre-order placed",
      message: `${order.quantityKg} kg of ${title} is awaiting payment.`,
      createdAt: order.createdAt,
      actionUrl: "/dashboard/user/orders",
    });

    if (order.status === "cancelled" && !refundPendingOrderIds.has(String(order._id))) {
      events.push({
        id: `order_cancelled:${order._id}`,
        type: "order_cancelled",
        category: "order",
        title: "Pre-order cancelled",
        message: `Your pre-order for ${title} was cancelled.`,
        createdAt: order.updatedAt,
        actionUrl: "/dashboard/user/orders",
      });
    }

    if (order.paymentStatus === "refund_pending" && !refundPendingOrderIds.has(String(order._id))) {
      events.push({
        id: `order_refund_pending:${order._id}`,
        type: "order_refund_pending",
        category: "payment",
        title: "Refund pending",
        message: `Your pre-order for ${title} is awaiting refund processing.`,
        createdAt: order.updatedAt,
        actionUrl: "/dashboard/user/payments",
      });
    }

    const batch = batchMap.get(String(order.batchId));
    if (batch && batch.status !== "open" && batch.updatedAt.getTime() >= order.createdAt.getTime()) {
      events.push({
        id: `order_batch_status:${order._id}:${batch.status}`,
        type: "order_batch_status",
        category: "batch",
        title: `Batch ${batch.status.toLowerCase()}`,
        message: `${title} is now ${batch.status.toLowerCase()}.`,
        createdAt: batch.updatedAt,
        actionUrl: "/dashboard/user/orders",
      });
    }
  }

  for (const payment of leanPayments) {
    const amountLabel = `${payment.currency} ${payment.amount}`;
    if (payment.status === "validated") {
      events.push({
        id: `payment_validated:${payment._id}`,
        type: "payment_validated",
        category: "payment",
        title: "Payment confirmed",
        message: `${amountLabel} was validated for your pre-order.`,
        createdAt: payment.validatedAt ?? payment.updatedAt,
        actionUrl: "/dashboard/user/payments",
      });
    } else if (payment.status === "refund_pending") {
      events.push({
        id: `payment_refund_pending:${payment._id}`,
        type: "payment_refund_pending",
        category: "payment",
        title: "Refund pending",
        message: `${amountLabel} was validated but fulfilment is unavailable; your payment is preserved awaiting refund processing.`,
        createdAt: payment.updatedAt,
        actionUrl: "/dashboard/user/payments",
      });
    } else if (payment.status === "failed") {
      events.push({
        id: `payment_failed:${payment._id}`,
        type: "payment_failed",
        category: "payment",
        title: "Payment failed",
        message: `Your ${amountLabel} payment attempt failed. Your order remains pending payment.`,
        createdAt: payment.updatedAt,
        actionUrl: "/dashboard/user/payments",
      });
    } else if (payment.status === "cancelled") {
      events.push({
        id: `payment_cancelled:${payment._id}`,
        type: "payment_cancelled",
        category: "payment",
        title: "Payment cancelled",
        message: `Your ${amountLabel} payment attempt was cancelled. Your order remains pending payment.`,
        createdAt: payment.updatedAt,
        actionUrl: "/dashboard/user/payments",
      });
    }
    // "initiated" payments are not outcomes and never emit a notification.
  }

  return events;
}

async function deriveOperatorEvents(user: AuthenticatedUser): Promise<RawNotificationEvent[]> {
  const ownBatches = (await BatchModel.find({ operator: user.id })
    .sort({ updatedAt: -1 })
    .limit(CANDIDATE_LIMIT)
    .select("title cropName status updatedAt availableKg totalKg")
    .lean()) as unknown as BatchLean[];

  if (ownBatches.length === 0) {
    return [];
  }

  const batchMap = new Map(ownBatches.map((batch) => [String(batch._id), batch]));

  const leanOrders = (await OrderModel.find({ batchId: { $in: ownBatches.map((batch) => batch._id) } })
    .sort({ createdAt: -1 })
    .limit(CANDIDATE_LIMIT)
    .lean()) as unknown as OrderLean[];

  const leanPayments = (await PaymentModel.find({
    order: { $in: leanOrders.map((order) => order._id) },
    status: { $in: ["validated", "refund_pending", "failed"] },
  })
    .sort({ createdAt: -1 })
    .limit(CANDIDATE_LIMIT)
    .lean()) as unknown as PaymentLean[];
  const orderMap = new Map(leanOrders.map((order) => [String(order._id), order]));

  const events: RawNotificationEvent[] = [];

  for (const order of leanOrders) {
    const title = batchTitle(batchMap, order.batchId);
    events.push({
      id: `order_created:${order._id}`,
      type: "order_created",
      category: "order",
      title: "New pre-order received",
      message: `${order.quantityKg} kg pre-order received for ${title}.`,
      createdAt: order.createdAt,
      actionUrl: `/dashboard/operator/batches/${order.batchId}/orders`,
    });
  }

  for (const payment of leanPayments) {
    const order = orderMap.get(String(payment.order));
    if (payment.status === "validated") {
      events.push({
        id: `payment_validated:${payment._id}`,
        type: "payment_validated",
        category: "payment",
        title: "Payment validated",
        message: `${payment.currency} ${payment.amount} validated for a pre-order on your batch.`,
        createdAt: payment.validatedAt ?? payment.updatedAt,
        actionUrl: order ? `/dashboard/operator/batches/${order.batchId}/orders` : "/dashboard/operator/batches",
      });
    } else if (payment.status === "refund_pending") {
      events.push({
        id: `payment_refund_pending:${payment._id}`,
        type: "payment_refund_pending",
        category: "payment",
        title: "Refund pending",
        message: `${payment.currency} ${payment.amount} for your batch order is awaiting refund processing.`,
        createdAt: payment.updatedAt,
        actionUrl: order ? `/dashboard/operator/batches/${order.batchId}/orders` : "/dashboard/operator/batches",
      });
    } else if (payment.status === "failed") {
      events.push({
        id: `payment_failed:${payment._id}`,
        type: "payment_failed",
        category: "payment",
        title: "Payment failed",
        message: `${payment.currency} ${payment.amount} payment attempt failed for a pre-order on your batch.`,
        createdAt: payment.updatedAt,
        actionUrl: order ? `/dashboard/operator/batches/${order.batchId}/orders` : "/dashboard/operator/batches",
      });
    }
  }

  for (const batch of ownBatches) {
    if (batch.status === "open") continue;
    events.push({
      id: `batch_status:${batch._id}:${batch.status}`,
      type: "batch_status",
      category: "batch",
      title: `Batch ${batch.status.toLowerCase()}`,
      message: `${batch.title} is now ${batch.status.toLowerCase()}.`,
      createdAt: batch.updatedAt,
      actionUrl: `/dashboard/operator/batches/${batch._id}/orders`,
    });
  }

  return events;
}

async function deriveAdminEvents(): Promise<RawNotificationEvent[]> {
  const [pendingOperators, refundPayments, failedPayments] = await Promise.all([
    UserModel.find({
      role: "user",
      isVerified: false,
      farmName: { $exists: true, $nin: [null, ""] },
    })
      .sort({ createdAt: -1 })
      .limit(ADMIN_CANDIDATE_LIMIT)
      .select("name farmName createdAt")
      .lean(),
    PaymentModel.find({ status: "refund_pending" })
      .sort({ createdAt: -1 })
      .limit(ADMIN_CANDIDATE_LIMIT)
      .lean(),
    PaymentModel.find({ status: "failed" })
      .sort({ createdAt: -1 })
      .limit(ADMIN_CANDIDATE_LIMIT)
      .lean(),
  ]);

  const events: RawNotificationEvent[] = [];

  for (const applicant of pendingOperators as unknown as PendingOperatorLean[]) {
    events.push({
      id: `operator_pending:${applicant._id}`,
      type: "operator_pending",
      category: "operator",
      title: "Operator awaiting verification",
      message: `${applicant.farmName ?? applicant.name} applied for operator access.`,
      createdAt: applicant.createdAt,
      actionUrl: "/dashboard/admin/users",
    });
  }

  for (const payment of refundPayments as unknown as PaymentLean[]) {
    events.push({
      id: `payment_refund_pending:${payment._id}`,
      type: "payment_refund_pending",
      category: "payment",
      title: "Refund pending",
      message: `${payment.currency} ${payment.amount} validated payment awaiting refund processing.`,
      createdAt: payment.updatedAt,
      actionUrl: "/dashboard/admin/transactions",
    });
  }

  for (const payment of failedPayments as unknown as PaymentLean[]) {
    events.push({
      id: `payment_failed:${payment._id}`,
      type: "payment_failed",
      category: "payment",
      title: "Payment failed",
      message: `${payment.currency} ${payment.amount} payment attempt failed validation.`,
      createdAt: payment.updatedAt,
      actionUrl: "/dashboard/admin/transactions",
    });
  }

  // NOTE: operator approval/rejection timestamps are not stored on the user
  // document, so historical verification events cannot be reconstructed
  // reliably and are intentionally not fabricated here.
  return events;
}

async function deriveEventsForUser(user: AuthenticatedUser): Promise<RawNotificationEvent[]> {
  switch (user.role) {
    case "operator":
      return deriveOperatorEvents(user);
    case "admin":
      return deriveAdminEvents();
    default:
      return deriveBuyerEvents(user);
  }
}

export async function getMyNotifications(
  user: AuthenticatedUser,
  options: { category?: NotificationCategory; unreadOnly?: boolean; limit: number },
) {
  const events = await deriveEventsForUser(user);
  const feed = buildNotificationFeed(events, parseLastReadAt(user), options);

  return {
    notifications: feed.notifications,
    summary: feed.summary,
  };
}

export async function markAllNotificationsRead(userId: string) {
  const updated = (await UserModel.findByIdAndUpdate(
    userId,
    { $set: { notificationsLastReadAt: new Date() } },
    { returnDocument: "after" },
  ).lean()) as UserLeanDocument | null;

  if (!updated) {
    throw new HttpError(404, "User not found.");
  }

  const refreshedUser = serializeAuthenticatedUser(updated);
  const events = await deriveEventsForUser(refreshedUser);
  const feed = buildNotificationFeed(events, parseLastReadAt(refreshedUser), { limit: CANDIDATE_LIMIT });

  return {
    unread: feed.summary.unread,
    read: feed.summary.read,
    total: feed.summary.total,
    lastReadAt: updated.notificationsLastReadAt ? new Date(updated.notificationsLastReadAt).toISOString() : null,
  };
}

export function isValidObjectId(id: string): boolean {
  return mongoose.Types.ObjectId.isValid(id);
}
