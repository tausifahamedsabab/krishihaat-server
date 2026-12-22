import mongoose, { Schema } from "mongoose";

export const PAYMENT_STATUSES = [
  "initiated",
  "validated",
  "failed",
  "cancelled",
  "refund_pending",
] as const;

export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export interface PaymentDocumentFields {
  order: mongoose.Types.ObjectId;
  user: mongoose.Types.ObjectId;
  amount: number;
  currency: string;
  tranId?: string | null;
  gatewayValidationId?: string | null;
  status: PaymentStatus;
  validatedAt?: Date | null;
}

const paymentSchema = new Schema<PaymentDocumentFields>(
  {
    order: { type: Schema.Types.ObjectId, ref: "Order", required: true, unique: true },
    user: { type: Schema.Types.ObjectId, ref: "User", required: true },
    amount: { type: Number, required: true, min: 0 },
    currency: { type: String, required: true, default: "BDT" },
    tranId: { type: String, default: undefined, unique: true, sparse: true },
    gatewayValidationId: { type: String, default: undefined },
    status: { type: String, enum: PAYMENT_STATUSES, required: true, default: "initiated", index: true },
    validatedAt: { type: Date, default: undefined },
  },
  { timestamps: true },
);

paymentSchema.index({ user: 1, createdAt: -1 });

export const PaymentModel =
  mongoose.models.Payment ?? mongoose.model<PaymentDocumentFields>("Payment", paymentSchema);
