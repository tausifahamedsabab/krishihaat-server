import mongoose, { Schema } from "mongoose";

export const ORDER_STATUSES = [
  "pending",
  "confirmed",
  "dispatched",
  "delivered",
  "failed",
  "cancelled",
] as const;

export type OrderStatus = (typeof ORDER_STATUSES)[number];

/**
 * Statuses of an order whose payment is confirmed, including later
 * fulfilment stages. Revenue and "paid" counts use this set so dispatching
 * or delivering a batch never makes money disappear from the totals.
 */
export const PAID_ORDER_STATUSES = ["confirmed", "dispatched", "delivered"] as const;

/** PDF payment status of an order. */
export const ORDER_PAYMENT_STATUSES = ["unpaid", "paid", "refund_pending"] as const;

export type OrderPaymentStatus = (typeof ORDER_PAYMENT_STATUSES)[number];

export const ORDER_TYPES = ["normal", "preorder"] as const;

export type OrderType = (typeof ORDER_TYPES)[number];

/**
 * Preorder queue lifecycle (extra feature, not an assignment requirement;
 * only set on preorder orders). Missing on legacy orders.
 * - queued: waiting for incoming stock, no payment possible yet.
 * - allocated: stock reserved for this order; pay within the 24h window.
 * - fulfilled: paid; the reserved stock is now a completed sale.
 * - expired: allocation deadline passed; stock was released and the order
 *   is cancelled.
 */
export const PREORDER_STATES = ["queued", "allocated", "fulfilled", "expired"] as const;

export type PreorderState = (typeof PREORDER_STATES)[number];

export interface OrderDocumentFields {
  // PDF-required fields.
  batchId: mongoose.Types.ObjectId;
  batchTitle: string;
  cropName: string;
  image?: string | null;
  harvestDate: Date;
  operatorEmail: string;
  farmName: string;
  buyerName: string;
  buyerEmail: string;
  buyerPhone: string;
  deliveryAddress: string;
  deliveryDistrict: string;
  quantityKg: number;
  pricePerKg: number;
  deliveryCharge: number;
  totalAmount: number;
  status: OrderStatus;
  paymentStatus: OrderPaymentStatus;
  tranId?: string | null;
  createdAt: Date;
  updatedAt: Date;
  // Extras: ownership reference and the preorder queue (not in the PDF).
  user: mongoose.Types.ObjectId;
  orderType: OrderType;
  preorderState?: PreorderState;
  allocatedAt?: Date | null;
  allocationExpiresAt?: Date | null;
}

const orderSchema = new Schema<OrderDocumentFields>(
  {
    batchId: { type: Schema.Types.ObjectId, ref: "Batch", required: true, index: true },
    batchTitle: { type: String, required: true, trim: true },
    cropName: { type: String, required: true, trim: true },
    image: { type: String, default: undefined },
    harvestDate: { type: Date, required: true },
    operatorEmail: { type: String, required: true, trim: true, lowercase: true },
    farmName: { type: String, required: true, trim: true },
    buyerName: { type: String, required: true, trim: true },
    buyerEmail: { type: String, required: true, trim: true, lowercase: true },
    buyerPhone: { type: String, required: true, trim: true },
    deliveryAddress: { type: String, required: true, trim: true },
    deliveryDistrict: { type: String, required: true, trim: true },
    quantityKg: {
      type: Number,
      required: true,
      min: 1,
      validate: {
        validator: (value: number) => Number.isInteger(value),
        message: "quantityKg must be a whole number.",
      },
    },
    pricePerKg: { type: Number, required: true, min: 0 },
    deliveryCharge: { type: Number, required: true, min: 0 },
    totalAmount: { type: Number, required: true, min: 0 },
    status: {
      type: String,
      enum: ORDER_STATUSES,
      required: true,
      default: "pending",
      index: true,
    },
    paymentStatus: {
      type: String,
      enum: ORDER_PAYMENT_STATUSES,
      required: true,
      default: "unpaid",
      index: true,
    },
    // Unique transaction id sent to SSLCommerz; assigned when payment starts.
    tranId: { type: String, unique: true, sparse: true, default: undefined },

    // Extras (not required by the assignment PDF).
    user: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    orderType: { type: String, enum: ORDER_TYPES, default: "preorder", immutable: true },
    preorderState: { type: String, enum: PREORDER_STATES, default: undefined },
    allocatedAt: { type: Date, default: undefined },
    allocationExpiresAt: { type: Date, default: undefined },
  },
  { timestamps: true },
);

orderSchema.index({ user: 1, createdAt: -1 });
orderSchema.index({ batchId: 1, createdAt: -1 });
// FIFO preorder queue lookup per batch (extra feature).
orderSchema.index({ batchId: 1, orderType: 1, preorderState: 1, createdAt: 1 });

export const OrderModel =
  mongoose.models.Order ?? mongoose.model<OrderDocumentFields>("Order", orderSchema);
