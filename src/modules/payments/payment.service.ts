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

export async function getBuyerPaymentById(userId: string, paymentId: string) {
  if (!mongoose.Types.ObjectId.isValid(paymentId)) {
    return null;
  }

  const payment = (await PaymentModel.findOne({ _id: paymentId, user: userId })
    .populate("order", "status quantityKg totalAmount")
    .lean()) as PaymentLean | null;

  return payment ? serializePayment(payment) : null;
}
