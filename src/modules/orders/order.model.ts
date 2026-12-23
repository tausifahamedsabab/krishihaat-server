import mongoose, { Schema } from "mongoose";

export const ORDER_STATUSES = [
  "pending_payment",
  "paid",
  "dispatched",
  "delivered",
  "cancelled",
  "refund_pending",
] as const;

export type OrderStatus = (typeof ORDER_STATUSES)[number];

/**
 * Statuses of an order whose payment is confirmed, including later
 * fulfilment stages. Revenue and "paid" counts use this set so dispatching
 * or delivering a batch never makes money disappear from the totals.
 */
export const PAID_ORDER_STATUSES = ["paid", "dispatched", "delivered"] as const;

export const ORDER_TYPES = ["normal", "preorder"] as const;

export type OrderType = (typeof ORDER_TYPES)[number];

/**
 * Preorder queue lifecycle (only set on preorder orders created after the
 * queue foundation). Missing on legacy orders, which keep their original
 * immediate-payment behavior.
 * - queued: waiting for incoming stock, no payment possible yet.
 * - allocated: stock reserved for this order; pay within the 24h window.
 * - fulfilled: paid; the reserved stock is now a completed sale.
 * - expired: allocation deadline passed; stock was released and the order
 *   is cancelled.
 */
export const PREORDER_STATES = ["queued", "allocated", "fulfilled", "expired"] as const;

export type PreorderState = (typeof PREORDER_STATES)[number];

export interface DeliverySnapshot {
  fullName: string;
  phone: string;
  district: string;
  address: string;
}

const deliverySnapshotSchema = new Schema<DeliverySnapshot>(
  {
    fullName: { type: String, required: true, trim: true },
    phone: { type: String, required: true, trim: true },
    district: { type: String, required: true, trim: true },
    address: { type: String, required: true, trim: true },
  },
  { _id: false },
);

export interface OrderDocumentFields {
  user: mongoose.Types.ObjectId;
  batch: mongoose.Types.ObjectId;
  quantityKg: number;
  unitPricePerKg: number;
  deliveryCharge: number;
  totalAmount: number;
  status: OrderStatus;
  orderType: OrderType;
  preorderState?: PreorderState;
  allocatedAt?: Date | null;
  allocationExpiresAt?: Date | null;
  delivery: DeliverySnapshot;
}

const orderSchema = new Schema<OrderDocumentFields>(
  {
    user: { type: Schema.Types.ObjectId, ref: "User", required: true },
    batch: { type: Schema.Types.ObjectId, ref: "Batch", required: true },
    quantityKg: {
      type: Number,
      required: true,
      min: 1,
      validate: {
        validator: (value: number) => Number.isInteger(value),
        message: "quantityKg must be a whole number.",
      },
    },
    unitPricePerKg: { type: Number, required: true, min: 0 },
    deliveryCharge: { type: Number, required: true, min: 0 },
    totalAmount: { type: Number, required: true, min: 0 },
    status: { type: String, enum: ORDER_STATUSES, required: true, default: "pending_payment", index: true },
    // Immutable snapshot decided by the server at creation time: a normal
    // order when stock was available, a preorder when the batch was stocked
    // out. Legacy orders without this field are interpreted as "preorder"
    // when serialized.
    orderType: { type: String, enum: ORDER_TYPES, default: "preorder", immutable: true },
    // Preorder queue lifecycle. Server-owned only; never accepted from
    // client input. Legacy orders have no value and keep legacy behavior.
    preorderState: { type: String, enum: PREORDER_STATES, default: undefined },
    allocatedAt: { type: Date, default: undefined },
    allocationExpiresAt: { type: Date, default: undefined },
    delivery: { type: deliverySnapshotSchema, required: true },
  },
  { timestamps: true },
);

orderSchema.index({ user: 1, createdAt: -1 });
orderSchema.index({ batch: 1, createdAt: -1 });
// FIFO preorder queue lookup per batch.
orderSchema.index({ batch: 1, orderType: 1, preorderState: 1, createdAt: 1 });

export const OrderModel =
  mongoose.models.Order ?? mongoose.model<OrderDocumentFields>("Order", orderSchema);
