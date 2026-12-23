import mongoose, { Types } from "mongoose";

import { HttpError } from "../../common/http-error.js";
import { env } from "../../config/env.js";
import { BatchModel, type BatchDocumentFields } from "../batches/batch.model.js";
import {
  initiatePaymentForOrder,
  type PaymentProcessingDeps,
} from "../payments/payment.service.js";
import { UserModel } from "../users/user.model.js";
import {
  ORDER_STATUSES,
  OrderModel,
  PAID_ORDER_STATUSES,
  type OrderPaymentStatus,
  type OrderStatus,
  type OrderType,
  type PreorderState,
} from "./order.model.js";

export interface BuyerOrderInput {
  batchId: string;
  quantityKg: number;
  delivery: {
    fullName: string;
    phone: string;
    district: string;
    address: string;
  };
}

export interface BatchForOrder {
  pricePerKg: number;
  deliveryCharge: number;
  minOrderKg: number;
  availableKg: number;
}

export interface OrderAmounts {
  pricePerKg: number;
  deliveryCharge: number;
  subtotal: number;
  totalAmount: number;
}

interface BatchLean extends BatchDocumentFields {
  _id: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

interface PopulatedBatchLean {
  _id: Types.ObjectId;
  title: string;
  cropName: string;
  district: string;
  harvestDate: Date;
  image?: string | null;
  farmName: string;
  status: string;
}

interface OrderLean {
  _id: Types.ObjectId;
  user: Types.ObjectId;
  batchId: Types.ObjectId | PopulatedBatchLean;
  batchTitle?: string;
  cropName?: string;
  image?: string | null;
  harvestDate?: Date;
  operatorEmail?: string;
  farmName?: string;
  buyerName?: string;
  buyerEmail?: string;
  buyerPhone?: string;
  deliveryAddress?: string;
  deliveryDistrict?: string;
  quantityKg: number;
  pricePerKg?: number;
  deliveryCharge: number;
  totalAmount: number;
  status?: OrderStatus;
  paymentStatus?: OrderPaymentStatus;
  tranId?: string | null;
  orderType?: OrderType;
  preorderState?: PreorderState;
  allocatedAt?: Date | null;
  allocationExpiresAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}

export function calculateOrderAmounts(batch: BatchForOrder, quantityKg: number): OrderAmounts {
  const subtotal = roundMoney(batch.pricePerKg * quantityKg);
  return {
    pricePerKg: batch.pricePerKg,
    deliveryCharge: batch.deliveryCharge,
    subtotal,
    totalAmount: roundMoney(subtotal + batch.deliveryCharge),
  };
}

function requiredString(body: Record<string, unknown>, field: string): string {
  const value = body[field];
  if (typeof value !== "string" || value.trim() === "") {
    throw new HttpError(400, `Field "${field}" is required.`);
  }
  return value.trim();
}

export function parseBuyerOrderInput(body: Record<string, unknown>): BuyerOrderInput {
  const batchId = requiredString(body, "batchId");
  const quantityKg = body.quantityKg;

  if (typeof quantityKg !== "number" || !Number.isInteger(quantityKg) || quantityKg <= 0) {
    throw new HttpError(400, "Quantity must be a whole number of kilograms greater than zero.");
  }

  const deliveryRaw = body.delivery;
  if (typeof deliveryRaw !== "object" || deliveryRaw === null) {
    throw new HttpError(400, "Delivery details are required.");
  }
  const delivery = deliveryRaw as Record<string, unknown>;

  return {
    batchId,
    quantityKg,
    delivery: {
      fullName: requiredString(delivery, "fullName"),
      phone: requiredString(delivery, "phone"),
      district: requiredString(delivery, "district"),
      address: requiredString(delivery, "address"),
    },
  };
}

function startOfUtcDay(date: Date): number {
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

/**
 * PDF business rule: a buyer can order only from a batch that is "open" and
 * whose harvest date has not passed (the harvest day itself is still valid).
 * Dispatched, Delivered and Cancelled batches cannot be ordered. The legacy
 * `listingType` classification never decides this.
 */
export function validateBatchForOrder(batch: BatchLean | null, now: Date = new Date()): BatchLean {
  if (!batch) {
    throw new HttpError(404, "Harvest batch not found.");
  }
  if (batch.status !== "open") {
    throw new HttpError(400, "This batch is not open for orders.");
  }
  if (startOfUtcDay(batch.harvestDate) < startOfUtcDay(now)) {
    throw new HttpError(400, "The harvest date for this batch has passed.");
  }
  return batch;
}

function assertWholePositiveQuantity(quantityKg: number): void {
  if (!Number.isInteger(quantityKg) || quantityKg <= 0) {
    throw new HttpError(400, "Quantity must be a whole number of kilograms greater than zero.");
  }
}

function assertMinimumOrder(batch: BatchForOrder, quantityKg: number): void {
  if (quantityKg < batch.minOrderKg) {
    throw new HttpError(422, `Minimum order for this batch is ${batch.minOrderKg} kg.`);
  }
}

export function validateOrderQuantity(batch: BatchForOrder, quantityKg: number): void {
  assertWholePositiveQuantity(quantityKg);
  assertMinimumOrder(batch, quantityKg);
  if (quantityKg > batch.availableKg) {
    throw new HttpError(409, `Only ${batch.availableKg} kg is available for this batch.`);
  }
}

/**
 * A stock-out batch queues a preorder (extra feature), so only the quantity
 * shape and the batch minimum apply - there is no stock to compare yet.
 */
export function validatePreorderQuantity(batch: BatchForOrder, quantityKg: number): void {
  assertWholePositiveQuantity(quantityKg);
  assertMinimumOrder(batch, quantityKg);
}

export function serializeOrder(order: OrderLean) {
  const batchValue = order.batchId as unknown as PopulatedBatchLean | Types.ObjectId;
  const populatedBatch =
    batchValue && typeof batchValue === "object" && "_id" in batchValue
      ? (batchValue as PopulatedBatchLean)
      : null;

  return {
    id: String(order._id),
    userId: String(order.user),
    batchId: String(populatedBatch?._id ?? batchValue),
    // PDF snapshot fields (stored on the order at creation time).
    batchTitle: order.batchTitle ?? populatedBatch?.title ?? "Harvest batch",
    cropName: order.cropName ?? populatedBatch?.cropName ?? "",
    image: order.image ?? populatedBatch?.image ?? null,
    harvestDate: order.harvestDate ?? populatedBatch?.harvestDate ?? null,
    operatorEmail: order.operatorEmail ?? null,
    farmName: order.farmName ?? populatedBatch?.farmName ?? "",
    buyerName: order.buyerName ?? "",
    buyerEmail: order.buyerEmail ?? "",
    buyerPhone: order.buyerPhone ?? "",
    deliveryAddress: order.deliveryAddress ?? "",
    deliveryDistrict: order.deliveryDistrict ?? "",
    // Nested batch summary kept for existing UI consumers.
    batch: populatedBatch
      ? {
          id: String(populatedBatch._id),
          title: populatedBatch.title,
          cropName: populatedBatch.cropName,
          district: populatedBatch.district,
          harvestDate: populatedBatch.harvestDate,
          image: populatedBatch.image ?? null,
          farmName: populatedBatch.farmName,
          status: populatedBatch.status,
        }
      : { id: String(batchValue) },
    quantityKg: order.quantityKg,
    pricePerKg: order.pricePerKg ?? 0,
    deliveryCharge: order.deliveryCharge,
    totalAmount: order.totalAmount,
    status: order.status ?? "pending",
    paymentStatus: order.paymentStatus ?? "unpaid",
    tranId: order.tranId ?? null,
    // Legacy orders without a stored type are preorders.
    orderType: order.orderType ?? "preorder",
    // Queue lifecycle fields are null for normal and legacy orders.
    preorderState: order.preorderState ?? null,
    allocatedAt: order.allocatedAt ?? null,
    allocationExpiresAt: order.allocationExpiresAt ?? null,
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
  };
}

/**
 * Creates a pending/unpaid order. Batch stock is intentionally NOT
 * decremented or reserved here; stock is only decremented after a
 * successful server-to-server payment validation (PDF Challenge 4).
 */
export interface CreateOrderOptions {
  /**
   * Extra feature: allow a stock-out preorder that joins the FIFO queue.
   * Disabled by default so the PDF behavior (Sold Out) applies unless the
   * deployment explicitly turns it on.
   */
  allowStockOutPreorder?: boolean;
}

export async function createBuyerOrder(
  userId: string,
  input: BuyerOrderInput,
  options: CreateOrderOptions = {},
) {
  if (!mongoose.Types.ObjectId.isValid(input.batchId)) {
    throw new HttpError(404, "Harvest batch not found.");
  }

  const batch = (await BatchModel.findById(input.batchId).lean()) as BatchLean | null;
  const validBatch = validateBatchForOrder(batch);

  const allowStockOutPreorder = options.allowStockOutPreorder ?? env.enableStockOutPreorder;
  const isStockOut = validBatch.availableKg <= 0;
  if (isStockOut && !allowStockOutPreorder) {
    // PDF: a sold-out batch cannot be ordered.
    throw new HttpError(400, "This batch is sold out.");
  }

  // The server decides the order type from the persisted stock state only:
  // any available stock is a Normal Order, a stock-out batch queues a
  // Preorder for future incoming stock. Clients never choose or override it.
  const isPreorder = isStockOut;
  if (isPreorder) {
    validatePreorderQuantity(validBatch, input.quantityKg);
  } else {
    validateOrderQuantity(validBatch, input.quantityKg);
  }

  const buyer = (await UserModel.findById(userId).select("name email").lean()) as {
    name?: string;
    email?: string;
  } | null;
  if (!buyer) {
    throw new HttpError(404, "User not found.");
  }

  const amounts = calculateOrderAmounts(validBatch, input.quantityKg);
  const orderType: OrderType = isPreorder ? "preorder" : "normal";
  const created = await OrderModel.create({
    // PDF fields: buyer identity always comes from the authenticated user.
    batchId: validBatch._id,
    batchTitle: validBatch.title,
    cropName: validBatch.cropName,
    image: validBatch.image,
    harvestDate: validBatch.harvestDate,
    operatorEmail: validBatch.operatorEmail,
    farmName: validBatch.farmName,
    buyerName: buyer.name ?? input.delivery.fullName,
    buyerEmail: buyer.email ?? "",
    buyerPhone: input.delivery.phone,
    deliveryAddress: input.delivery.address,
    deliveryDistrict: input.delivery.district,
    quantityKg: input.quantityKg,
    pricePerKg: amounts.pricePerKg,
    deliveryCharge: amounts.deliveryCharge,
    totalAmount: amounts.totalAmount,
    status: "pending",
    paymentStatus: "unpaid",
    // Extras.
    user: userId,
    orderType,
    // Queued preorders wait for stock allocation before payment opens.
    ...(isPreorder ? { preorderState: "queued" } : {}),
  });

  return serializeOrder(created.toObject() as OrderLean);
}

export interface CreateBuyerOrderWithPaymentOptions extends CreateOrderOptions {
  /** Gateway/config injection used by tests (never by production callers). */
  paymentDeps?: PaymentProcessingDeps;
}

/**
 * PDF order flow: one request validates the order, saves it as
 * pending/unpaid with a unique tranId, starts the SSLCommerz session and
 * returns the GatewayPageURL for the client to redirect to immediately.
 *
 * A queued stock-out preorder (extra feature, flag-gated) has no payment to
 * start yet. If the gateway session fails, the order is kept so the buyer can
 * retry the payment from My Orders; the failed attempt is recorded as FAILED.
 */
export async function createBuyerOrderAndStartPayment(
  userId: string,
  input: BuyerOrderInput,
  options: CreateBuyerOrderWithPaymentOptions = {},
) {
  const order = await createBuyerOrder(userId, input, options);

  if (order.preorderState === "queued") {
    return { order, payment: null };
  }

  try {
    const payment = await initiatePaymentForOrder(userId, order.id, options.paymentDeps);
    return { order, payment };
  } catch (error) {
    const reason = error instanceof Error ? error.message : "Payment could not be started.";
    const status = error instanceof HttpError ? error.status : 502;
    throw new HttpError(
      status,
      `${reason} Your order was saved as pending - retry the payment from My Orders.`,
      { code: "ORDER_SAVED_PAYMENT_FAILED", cause: error },
    );
  }
}

export function parsePagination(pageRaw: unknown, limitRaw: unknown, defaultLimit = 10) {
  const page = Number.parseInt(String(pageRaw ?? "1"), 10);
  const limit = Number.parseInt(String(limitRaw ?? String(defaultLimit)), 10);

  if (!Number.isInteger(page) || page < 1) {
    throw new HttpError(400, "Page must be a positive integer.");
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
    throw new HttpError(400, "Limit must be an integer between 1 and 50.");
  }

  return { page, limit, skip: (page - 1) * limit };
}

export async function listBuyerOrders(
  userId: string,
  options: { page: number; limit: number; status?: string },
) {
  const filter: Record<string, unknown> = { user: userId };

  if (options.status) {
    if (!(ORDER_STATUSES as readonly string[]).includes(options.status)) {
      throw new HttpError(400, `Status must be one of: ${ORDER_STATUSES.join(", ")}.`);
    }
    filter.status = options.status;
  }

  const skip = (options.page - 1) * options.limit;
  const [total, orders] = await Promise.all([
    OrderModel.countDocuments(filter),
    OrderModel.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(options.limit)
      .populate("batchId", "title cropName district harvestDate image farmName status")
      .lean(),
  ]);

  return {
    data: (orders as unknown as OrderLean[]).map(serializeOrder),
    pagination: {
      page: options.page,
      limit: options.limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / options.limit)),
    },
  };
}

export async function getBuyerOrderById(userId: string, orderId: string) {
  if (!mongoose.Types.ObjectId.isValid(orderId)) {
    return null;
  }

  const order = (await OrderModel.findOne({ _id: orderId, user: userId })
    .populate("batchId", "title cropName district harvestDate image farmName status")
    .lean()) as OrderLean | null;

  return order ? serializeOrder(order) : null;
}

interface BuyerStatsAggregation {
  totalOrders: number;
  activeOrders: number;
  pendingOrders: number;
  paidOrders: number;
  cancelledOrders: number;
  refundPendingOrders: number;
  totalPaidAmount: number;
  totalKgPurchased: number;
}

export async function getBuyerOrderStats(userId: string) {
  const match = { user: new mongoose.Types.ObjectId(userId) };

  const [stats] = (await OrderModel.aggregate([
    { $match: match },
    {
      $group: {
        _id: null,
        totalOrders: { $sum: 1 },
        // PDF: Active Orders = confirmed + dispatched.
        activeOrders: {
          $sum: { $cond: [{ $in: ["$status", ["confirmed", "dispatched"]] }, 1, 0] },
        },
        pendingOrders: { $sum: { $cond: [{ $eq: ["$status", "pending"] }, 1, 0] } },
        paidOrders: { $sum: { $cond: [{ $in: ["$status", PAID_ORDER_STATUSES] }, 1, 0] } },
        cancelledOrders: { $sum: { $cond: [{ $eq: ["$status", "cancelled"] }, 1, 0] } },
        refundPendingOrders: {
          $sum: { $cond: [{ $eq: ["$paymentStatus", "refund_pending"] }, 1, 0] },
        },
        totalPaidAmount: {
          $sum: { $cond: [{ $in: ["$status", PAID_ORDER_STATUSES] }, "$totalAmount", 0] },
        },
        totalKgPurchased: {
          $sum: { $cond: [{ $in: ["$status", PAID_ORDER_STATUSES] }, "$quantityKg", 0] },
        },
      },
    },
  ])) as BuyerStatsAggregation[];

  const recentOrders = (await OrderModel.find(match)
    .sort({ createdAt: -1 })
    .limit(5)
    .populate("batchId", "title cropName district harvestDate image farmName status")
    .lean()) as unknown as OrderLean[];

  return {
    totalOrders: stats?.totalOrders ?? 0,
    activeOrders: stats?.activeOrders ?? 0,
    pendingOrders: stats?.pendingOrders ?? 0,
    paidOrders: stats?.paidOrders ?? 0,
    cancelledOrders: stats?.cancelledOrders ?? 0,
    refundPendingOrders: stats?.refundPendingOrders ?? 0,
    totalPaidAmount: stats?.totalPaidAmount ?? 0,
    totalKgPurchased: stats?.totalKgPurchased ?? 0,
    recentOrders: recentOrders.map(serializeOrder),
  };
}
