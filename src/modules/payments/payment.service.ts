import mongoose, { Types } from "mongoose";

import { HttpError } from "../../common/http-error.js";
import { PAYMENT_STATUSES, PaymentModel, type PaymentStatus } from "./payment.model.js";

interface PopulatedOrderLean {
  _id: Types.ObjectId;
  status: string;
  quantityKg: number;
  totalAmount: number;
}

interface PaymentLean {
  _id: Types.ObjectId;
  order: Types.ObjectId | PopulatedOrderLean;
  user: Types.ObjectId;
  amount: number;
  currency: string;
  tranId?: string | null;
  gatewayValidationId?: string | null;
  status: PaymentStatus;
  validatedAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export function serializePayment(payment: PaymentLean) {
  const orderValue = payment.order as unknown as PopulatedOrderLean | Types.ObjectId;
  const populatedOrder =
    orderValue && typeof orderValue === "object" && "_id" in orderValue
      ? (orderValue as PopulatedOrderLean)
      : null;

  return {
    id: String(payment._id),
    orderId: String(populatedOrder?._id ?? orderValue),
    orderStatus: populatedOrder?.status ?? null,
    orderQuantityKg: populatedOrder?.quantityKg ?? null,
    amount: payment.amount,
    currency: payment.currency,
    tranId: payment.tranId ?? null,
    gatewayValidationId: payment.gatewayValidationId ?? null,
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
      .populate("order", "status quantityKg totalAmount")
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
      .populate("order", "status quantityKg totalAmount")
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

export async function getBuyerPaymentById(userId: string, paymentId: string) {
  if (!mongoose.Types.ObjectId.isValid(paymentId)) {
    return null;
  }

  const payment = (await PaymentModel.findOne({ _id: paymentId, user: userId })
    .populate("order", "status quantityKg totalAmount")
    .lean()) as PaymentLean | null;

  return payment ? serializePayment(payment) : null;
}
