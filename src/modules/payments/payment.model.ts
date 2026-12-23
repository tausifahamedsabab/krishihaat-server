import mongoose, { Schema } from "mongoose";

/**
 * PDF outcome statuses are VALID / FAILED / CANCELLED. `initiated` is the
 * pre-gateway state of a checkout session that has not been completed yet
 * (the callback later moves it to one of the PDF values).
 */
export const PAYMENT_STATUSES = ["initiated", "VALID", "FAILED", "CANCELLED"] as const;

/**
 * Actual payment outcomes. `initiated` is only the internal pre-gateway state,
 * so it never appears in buyer/admin histories, transaction lists or revenue.
 */
export const PAYMENT_OUTCOME_STATUSES = ["VALID", "FAILED", "CANCELLED"] as const;

export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export interface PaymentDocumentFields {
  // PDF-required fields.
  orderId: mongoose.Types.ObjectId;
  batchId: mongoose.Types.ObjectId;
  tranId?: string | null;
  valId?: string | null;
  amount: number;
  currency: string;
  status: PaymentStatus;
  cardType?: string | null;
  buyerEmail?: string | null;
  operatorEmail?: string | null;
  cropName?: string | null;
  createdAt: Date;
  updatedAt: Date;
  // Extras (not required by the assignment PDF).
  user: mongoose.Types.ObjectId;
  validatedAt?: Date | null;
}

const paymentSchema = new Schema<PaymentDocumentFields>(
  {
    // An order can have several transaction records (a failed try, then a
    // valid one), so this reference is not unique.
    orderId: { type: Schema.Types.ObjectId, ref: "Order", required: true, index: true },
    batchId: { type: Schema.Types.ObjectId, ref: "Batch", required: true, index: true },
    tranId: { type: String, default: undefined, unique: true, sparse: true },
    valId: { type: String, default: undefined },
    amount: { type: Number, required: true, min: 0 },
    currency: { type: String, required: true, default: "BDT", enum: ["BDT"] },
    status: { type: String, enum: PAYMENT_STATUSES, required: true, default: "initiated", index: true },
    cardType: { type: String, default: undefined },
    buyerEmail: { type: String, trim: true, lowercase: true, default: undefined },
    operatorEmail: { type: String, trim: true, lowercase: true, default: undefined },
    cropName: { type: String, trim: true, default: undefined },

    // Extras.
    user: { type: Schema.Types.ObjectId, ref: "User", required: true },
    validatedAt: { type: Date, default: undefined },
  },
  { timestamps: true },
);

paymentSchema.index({ user: 1, createdAt: -1 });

export const PaymentModel =
  mongoose.models.Payment ?? mongoose.model<PaymentDocumentFields>("Payment", paymentSchema);
