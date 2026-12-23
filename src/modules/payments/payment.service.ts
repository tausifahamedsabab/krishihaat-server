import mongoose, { Types } from "mongoose";

import { HttpError } from "../../common/http-error.js";
import { BatchModel } from "../batches/batch.model.js";
import { OrderModel, PAID_ORDER_STATUSES } from "../orders/order.model.js";
import { processPreorderAllocations } from "../orders/preorder.service.js";
import { UserModel, type UserLeanDocument } from "../users/user.model.js";
import { PAYMENT_STATUSES, PaymentModel, type PaymentStatus } from "./payment.model.js";
import {
  evaluateValidation,
  generateTranId,
  getSslCommerzConfig,
  initiateSslSession,
  validateWithGateway,
  type SslCommerzConfig,
  type SslCommerzOverrides,
} from "./sslcommerz.service.js";

interface PopulatedOrderLean {
  _id: Types.ObjectId;
  status: string;
  quantityKg: number;
  totalAmount: number;
}

interface PaymentLean {
  _id: Types.ObjectId;
  orderId: Types.ObjectId | PopulatedOrderLean;
  batchId: Types.ObjectId;
  user: Types.ObjectId;
  amount: number;
  currency: string;
  tranId?: string | null;
  valId?: string | null;
  status: PaymentStatus;
  cardType?: string | null;
  buyerEmail?: string | null;
  operatorEmail?: string | null;
  cropName?: string | null;
  validatedAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export function serializePayment(payment: PaymentLean) {
  const orderValue = payment.orderId as unknown as PopulatedOrderLean | Types.ObjectId;
  const populatedOrder =
    orderValue && typeof orderValue === "object" && "_id" in orderValue
      ? (orderValue as PopulatedOrderLean)
      : null;

  return {
    id: String(payment._id),
    orderId: String(populatedOrder?._id ?? orderValue),
    batchId: String(payment.batchId),
    orderStatus: populatedOrder?.status ?? null,
    orderQuantityKg: populatedOrder?.quantityKg ?? null,
    amount: payment.amount,
    currency: payment.currency,
    tranId: payment.tranId ?? null,
    valId: payment.valId ?? null,
    cardType: payment.cardType ?? null,
    buyerEmail: payment.buyerEmail ?? null,
    operatorEmail: payment.operatorEmail ?? null,
    cropName: payment.cropName ?? null,
    status: payment.status,
    validatedAt: payment.validatedAt ?? null,
    createdAt: payment.createdAt,
    updatedAt: payment.updatedAt,
  };
}

export async function listBuyerPayments(
  userId: string,
  options: { page: number; limit: number; status?: string },
) {
  const filter: Record<string, unknown> = { user: userId };

  if (options.status) {
    if (!(PAYMENT_STATUSES as readonly string[]).includes(options.status)) {
      throw new HttpError(400, `Status must be one of: ${PAYMENT_STATUSES.join(", ")}.`);
    }
    filter.status = options.status;
  }

  const skip = (options.page - 1) * options.limit;
  const [total, payments] = await Promise.all([
    PaymentModel.countDocuments(filter),
    PaymentModel.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(options.limit)
      .populate("orderId", "status quantityKg totalAmount")
      .lean(),
  ]);

  return {
    data: (payments as unknown as PaymentLean[]).map(serializePayment),
    pagination: {
      page: options.page,
      limit: options.limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / options.limit)),
    },
  };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export async function listAdminPayments(options: {
  page: number;
  limit: number;
  q?: string;
  status?: string;
  dateFrom?: string;
  dateTo?: string;
}) {
  const filter: Record<string, unknown> = {};

  if (options.status) {
    if (!(PAYMENT_STATUSES as readonly string[]).includes(options.status)) {
      throw new HttpError(400, `Status must be one of: ${PAYMENT_STATUSES.join(", ")}.`);
    }
    filter.status = options.status;
  }

  if (options.q) {
    const orClauses: Record<string, unknown>[] = [
      { tranId: { $regex: escapeRegExp(options.q), $options: "i" } },
    ];
    if (mongoose.Types.ObjectId.isValid(options.q)) {
      orClauses.push({ order: options.q });
      orClauses.push({ _id: options.q });
    }
    filter.$or = orClauses;
  }

  const createdAt: Record<string, Date> = {};
  if (options.dateFrom) {
    const from = new Date(options.dateFrom);
    if (Number.isNaN(from.getTime())) throw new HttpError(400, "dateFrom must be a valid date.");
    createdAt.$gte = from;
  }
  if (options.dateTo) {
    const to = new Date(options.dateTo);
    if (Number.isNaN(to.getTime())) throw new HttpError(400, "dateTo must be a valid date.");
    createdAt.$lte = to;
  }
  if (Object.keys(createdAt).length > 0) {
    filter.createdAt = createdAt;
  }

  const skip = (options.page - 1) * options.limit;
  const [total, payments] = await Promise.all([
    PaymentModel.countDocuments(filter),
    PaymentModel.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(options.limit)
      .populate("orderId", "status quantityKg totalAmount")
      .populate("user", "name email role")
      .lean(),
  ]);

  return {
    data: (payments as unknown as AdminPaymentLean[]).map(serializeAdminPayment),
    pagination: {
      page: options.page,
      limit: options.limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / options.limit)),
    },
  };
}

interface AdminPaymentLean extends Omit<PaymentLean, "user"> {
  user: Types.ObjectId | { _id: Types.ObjectId; name: string; email: string; role: string };
}

export function serializeAdminPayment(payment: AdminPaymentLean) {
  const userValue = payment.user as AdminPaymentLean["user"];
  const populatedUser =
    userValue && typeof userValue === "object" && "_id" in userValue
      ? (userValue as { _id: Types.ObjectId; name: string; email: string; role: string })
      : null;

  return {
    ...serializePayment(payment as unknown as PaymentLean),
    user: populatedUser
      ? {
          id: String(populatedUser._id),
          name: populatedUser.name,
          email: populatedUser.email,
          role: populatedUser.role,
        }
      : { id: String(userValue) },
  };
}

export async function getAdminPaymentById(paymentId: string) {
  if (!mongoose.Types.ObjectId.isValid(paymentId)) {
    return null;
  }

  const payment = (await PaymentModel.findById(paymentId)
    .populate("order", "status quantityKg totalAmount")
    .populate("user", "name email role")
    .lean()) as AdminPaymentLean | null;

  return payment ? serializeAdminPayment(payment) : null;
}

export interface PaymentProcessingDeps {
  fetchImpl?: typeof fetch;
  sslConfig?: SslCommerzConfig;
  sslOverrides?: SslCommerzOverrides;
}

function resolveSslConfig(deps: PaymentProcessingDeps): SslCommerzConfig {
  return deps.sslConfig ?? getSslCommerzConfig(deps.sslOverrides);
}

export async function initiatePaymentForOrder(
  userId: string,
  orderId: string,
  deps: PaymentProcessingDeps = {},
) {
  if (!mongoose.Types.ObjectId.isValid(orderId)) {
    throw new HttpError(404, "Order not found.");
  }

  const order = (await OrderModel.findOne({ _id: orderId, user: userId }).lean()) as {
    _id: Types.ObjectId;
    batchId: Types.ObjectId;
    totalAmount: number;
    status: string;
    orderType?: string;
    preorderState?: string;
    allocationExpiresAt?: Date | null;
    buyerName: string;
    buyerEmail: string;
    buyerPhone: string;
    deliveryAddress: string;
    deliveryDistrict: string;
    operatorEmail: string;
    cropName: string;
  } | null;

  if (!order) {
    throw new HttpError(404, "Order not found.");
  }
  if (order.status !== "pending") {
    throw new HttpError(409, "This order is not awaiting payment.");
  }
  // Queued preorders have no stock allocated yet, so payment stays closed.
  if (order.preorderState === "queued") {
    throw new HttpError(
      409,
      "This preorder is waiting for stock allocation. Payment opens once stock is allocated.",
    );
  }
  if (
    order.preorderState === "allocated" &&
    order.allocationExpiresAt &&
    order.allocationExpiresAt.getTime() <= Date.now()
  ) {
    // Expired allocation: release it (and offer the stock to the next
    // preorder) before refusing this payment.
    await processPreorderAllocations(String(order.batchId));
    throw new HttpError(409, "The payment window for this allocation has expired.");
  }
  if (order.preorderState === "expired") {
    throw new HttpError(409, "This preorder allocation has expired. Please place a new preorder.");
  }

  const config = resolveSslConfig(deps);
  const tranId = generateTranId();

  const payment = await PaymentModel.create({
    orderId: order._id,
    batchId: order.batchId,
    user: userId,
    amount: order.totalAmount,
    currency: "BDT",
    tranId,
    status: "initiated",
    buyerEmail: order.buyerEmail,
    operatorEmail: order.operatorEmail,
    cropName: order.cropName,
  });

  // PDF orders collection keeps the unique transaction id on the order.
  await OrderModel.findOneAndUpdate({ _id: order._id }, { $set: { tranId } }).lean();

  const buyer = (await UserModel.findById(userId)
    .select("name email phone")
    .lean()) as UserLeanDocument | null;

  try {
    const session = await initiateSslSession({
      amount: order.totalAmount,
      currency: "BDT",
      tranId,
      orderId: String(order._id),
      customer: {
        name: buyer?.name ?? order.buyerName,
        email: buyer?.email ?? "customer@example.com",
        phone: order.buyerPhone || buyer?.phone || "0000000000",
        address: order.deliveryAddress,
        city: order.deliveryDistrict,
      },
      config,
      fetchImpl: deps.fetchImpl,
    });

    return {
      paymentId: String(payment._id),
      orderId: String(order._id),
      tranId,
      amount: order.totalAmount,
      currency: "BDT",
      gatewayUrl: session.gatewayUrl,
    };
  } catch (error) {
    await PaymentModel.findOneAndUpdate(
      { _id: payment._id, status: "initiated" },
      { $set: { status: "FAILED" } },
    ).lean();
    throw error;
  }
}

export type GatewayCallbackKind = "success" | "fail" | "cancel" | "ipn";

export type GatewayOutcome = "success" | "failed" | "cancelled" | "refund_pending" | "invalid";

/** True once an order's payment is confirmed (any fulfilment stage). */
function isPaidOrderStatus(status: string | undefined): boolean {
  return (PAID_ORDER_STATUSES as readonly string[]).includes(status ?? "");
}

interface CallbackPaymentLean extends Omit<PaymentLean, "user"> {
  user: Types.ObjectId;
}

interface CallbackOrderLean {
  _id: Types.ObjectId;
  batchId: Types.ObjectId;
  quantityKg: number;
  status: string;
  paymentStatus?: string;
  orderType?: string;
  preorderState?: string;
}

/**
 * Finalizes payment for an allocated preorder. Its stock was already
 * reserved when the allocation was made, so paying must never decrement
 * the batch again. If the allocation was released meanwhile (expired),
 * the payment is preserved for refund processing instead of touching stock.
 */
async function finalizeAllocatedPreorder(order: CallbackOrderLean): Promise<GatewayOutcome> {
  const finalized = await OrderModel.findOneAndUpdate(
    { _id: order._id, status: "pending", preorderState: "allocated" },
    {
      $set: {
        status: "confirmed",
        paymentStatus: "paid",
        preorderState: "fulfilled",
        allocatedAt: null,
        allocationExpiresAt: null,
      },
    },
  ).lean();

  if (finalized) {
    return "success";
  }

  const current = (await OrderModel.findById(order._id).lean()) as { status?: string } | null;
  if (current?.status === "confirmed") {
    return "success";
  }

  // The allocation was lost but the money was captured: the VALID payment
  // record is kept for refund processing (PDF Challenge 4 behavior).
  await OrderModel.findOneAndUpdate(
    { _id: order._id, status: { $in: ["pending", "cancelled", "failed"] } },
    { $set: { paymentStatus: "refund_pending" } },
  ).lean();
  return "refund_pending";
}

async function attemptStockAndFinalize(order: CallbackOrderLean): Promise<GatewayOutcome> {
  if (order.preorderState === "allocated") {
    return finalizeAllocatedPreorder(order);
  }

  if (order.preorderState) {
    // Queued or expired preorders can never take stock at payment time.
    const current = (await OrderModel.findById(order._id).lean()) as { status?: string } | null;
    if (isPaidOrderStatus(current?.status)) {
      return "success";
    }
    await OrderModel.findOneAndUpdate(
      { _id: order._id, status: { $in: ["pending", "cancelled", "failed"] } },
      { $set: { paymentStatus: "refund_pending" } },
    ).lean();
    return "refund_pending";
  }

  const updatedBatch = (await BatchModel.findOneAndUpdate(
    {
      _id: order.batchId,
      // PDF Challenge 4 uses status: 'open' for the atomic stock update.
      status: "open",
      availableKg: { $gte: order.quantityKg },
    },
    { $inc: { availableKg: -order.quantityKg } },
    { returnDocument: "after" },
  ).lean()) as unknown;

  if (updatedBatch) {
    await OrderModel.findOneAndUpdate(
      { _id: order._id, status: "pending" },
      { $set: { status: "confirmed", paymentStatus: "paid" } },
    ).lean();
    return "success";
  }

  await OrderModel.findOneAndUpdate(
    { _id: order._id, status: "pending" },
    { $set: { status: "cancelled", paymentStatus: "refund_pending" } },
  ).lean();
  return "refund_pending";
}

export async function processGatewayCallback(
  kind: GatewayCallbackKind,
  body: Record<string, unknown>,
  deps: PaymentProcessingDeps = {},
): Promise<{ outcome: GatewayOutcome; orderId: string | null; tranId: string | null }> {
  const tranId = typeof body.tran_id === "string" ? body.tran_id : null;
  if (!tranId) {
    return { outcome: "invalid", orderId: null, tranId: null };
  }

  const payment = (await PaymentModel.findOne({ tranId }).lean()) as CallbackPaymentLean | null;
  if (!payment) {
    return { outcome: "invalid", orderId: null, tranId };
  }

  const order = (await OrderModel.findById(payment.orderId).lean()) as CallbackOrderLean | null;
  if (!order) {
    return { outcome: "invalid", orderId: null, tranId };
  }

  const orderId = String(order._id);

  // Already-finalized payments: duplicates never re-run validation/stock.
  if (payment.status === "VALID" && isPaidOrderStatus(order.status)) {
    return { outcome: "success", orderId, tranId };
  }
  if (order.paymentStatus === "refund_pending") {
    return { outcome: "refund_pending", orderId, tranId };
  }

  if (kind === "fail" || kind === "cancel") {
    if (payment.status === "initiated") {
      await PaymentModel.findOneAndUpdate(
        { _id: payment._id, status: "initiated" },
        { $set: { status: kind === "fail" ? "FAILED" : "CANCELLED" } },
      ).lean();
      // PDF workflow: on fail or cancel the order becomes 'failed'.
      await OrderModel.findOneAndUpdate(
        { _id: order._id, status: "pending" },
        { $set: { status: "failed" } },
      ).lean();
    }
    return { outcome: kind === "fail" ? "failed" : "cancelled", orderId, tranId };
  }

  // success / ipn: a VALID payment whose fulfilment was interrupted
  // (order still pending) resumes at the stock step without
  // re-validating; the atomic decrement still runs at most once.
  if (payment.status === "VALID" && order.status === "pending") {
    const outcome = await attemptStockAndFinalize(order);
    return { outcome, orderId, tranId };
  }

  if (payment.status !== "initiated") {
    return { outcome: "invalid", orderId, tranId };
  }

  const valId = typeof body.val_id === "string" ? body.val_id : null;
  if (!valId) {
    return { outcome: "invalid", orderId, tranId };
  }

  const config = resolveSslConfig(deps);
  const validation = await validateWithGateway(valId, config, deps.fetchImpl);

  const isValid = evaluateValidation(validation, {
    tranId: payment.tranId ?? tranId,
    amount: payment.amount,
    currency: payment.currency,
  });

  if (!isValid) {
    await PaymentModel.findOneAndUpdate(
      { _id: payment._id, status: "initiated" },
      { $set: { status: "FAILED" } },
    ).lean();
    return { outcome: "invalid", orderId, tranId };
  }

  // Claim this payment exactly once; concurrent duplicates lose here and
  // then only re-check the already-finalized state above.
  const claimed = (await PaymentModel.findOneAndUpdate(
    { _id: payment._id, status: "initiated" },
    {
      $set: {
        status: "VALID",
        valId: validation.valId,
        cardType: validation.cardType ?? null,
        validatedAt: new Date(),
      },
    },
    { returnDocument: "after" },
  ).lean()) as CallbackPaymentLean | null;

  if (!claimed) {
    const current = (await PaymentModel.findById(payment._id).lean()) as CallbackPaymentLean | null;
    const currentOrder = order.status === "pending" ? order : ((await OrderModel.findById(order._id).lean()) as CallbackOrderLean | null);
    if (currentOrder?.paymentStatus === "refund_pending") {
      return { outcome: "refund_pending", orderId, tranId };
    }
    if (isPaidOrderStatus(currentOrder?.status)) {
      return { outcome: "success", orderId, tranId };
    }
    if (current?.status === "VALID" && currentOrder) {
      const outcome = await attemptStockAndFinalize(currentOrder);
      return { outcome, orderId, tranId };
    }
    return { outcome: "invalid", orderId, tranId };
  }

  const outcome = await attemptStockAndFinalize(order);
  return { outcome, orderId, tranId };
}

export async function getBuyerPaymentById(userId: string, paymentId: string) {
  if (!mongoose.Types.ObjectId.isValid(paymentId)) {
    return null;
  }

  const payment = (await PaymentModel.findOne({ _id: paymentId, user: userId })
    .populate("orderId", "status quantityKg totalAmount")
    .lean()) as PaymentLean | null;

  return payment ? serializePayment(payment) : null;
}
