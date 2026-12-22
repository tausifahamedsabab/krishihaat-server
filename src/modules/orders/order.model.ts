import mongoose, { Schema } from "mongoose";

export const ORDER_STATUSES = ["pending_payment", "paid", "cancelled", "refund_pending"] as const;

export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const ORDER_TYPES = ["normal", "preorder"] as const;

export type OrderType = (typeof ORDER_TYPES)[number];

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
    // Immutable snapshot decided by the server from the batch listingType
    // at creation time. Legacy orders without this field are interpreted
    // as "preorder" when serialized.
    orderType: { type: String, enum: ORDER_TYPES, default: "preorder", immutable: true },
    delivery: { type: deliverySnapshotSchema, required: true },
  },
  { timestamps: true },
);

orderSchema.index({ user: 1, createdAt: -1 });
orderSchema.index({ batch: 1, createdAt: -1 });

export const OrderModel =
  mongoose.models.Order ?? mongoose.model<OrderDocumentFields>("Order", orderSchema);
